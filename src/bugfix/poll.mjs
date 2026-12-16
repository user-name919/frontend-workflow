#!/usr/bin/env node
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { bugDir, CONFIG_HINT, loadConfig, paths, resolveHome, writeJson } from './config.mjs'
import { fetchActiveBugs } from './fetch.mjs'
import { loadLedger, mergeFetched, nextQueued, pendingNotifications, startedToday, updateLedger } from './ledger.mjs'
import { takeLock, lockHolder } from './lock.mjs'
import { notifyBug, processBug } from './runner.mjs'
import { renderWiki } from './wiki.mjs'

export async function tick(rawHome, dependencies = {}) {
  const home = resolveHome(rawHome)
  const log = dependencies.log || (line => console.log(`${new Date().toISOString()} ${line}`))
  const now = dependencies.now || (() => new Date())
  const config = await loadConfig(home)
  if (!config.workCode) {
    log(CONFIG_HINT)
    return { state: 'unconfigured' }
  }

  const locations = paths(home)
  // 查询锁只覆盖拉取和入队。处理耗时缺陷时，下一次轮询仍能发现新单。
  const releaseQuery = await takeLock(locations.queryLock)
  if (!releaseQuery) return { state: 'querying' }
  let merged
  try {
    const started = await updateLedger(home, ledger => {
      if (ledger.paused && !dependencies.forceQuery) return false
      const timestamp = now().toISOString()
      ledger.poll = { ...ledger.poll, startedAt: timestamp }
      if (dependencies.scheduled) ledger.poll.scheduledAt = timestamp
      return true
    })
    if (!started) return { state: 'paused' }
    let items
    try {
      items = await fetchActiveBugs(config, dependencies.fetch)
    } catch (error) {
      log(`查询 bug 失败，本轮跳过：${error.message}`)
      await updateLedger(home, ledger => {
        ledger.poll = { ...ledger.poll, finishedAt: now().toISOString(), state: 'fetch-failed', error: error.message }
      })
      return { state: 'fetch-failed' }
    }

    merged = await updateLedger(home, async ledger => {
      const result = mergeFetched(ledger, items, config)
      const byId = new Map(items.map(item => [item.id, item]))
      // 先落 Bug 原文，再公布 QUEUED。其他进程领到任务时一定能读到 bug.json。
      for (const id of [...result.added, ...result.requeued]) {
        await writeJson(path.join(bugDir(home, id), 'bug.json'), byId.get(id))
      }
      ledger.poll = { ...ledger.poll, finishedAt: now().toISOString(), state: 'ok', ...result }
      return result
    })
  } finally {
    await releaseQuery()
  }
  if (merged.added.length || merged.requeued.length) {
    log(`新增 ${merged.added.length} 个、重新入队 ${merged.requeued.length} 个 bug`)
  }
  return drainQueue(home, { log, now, merged })
}

export async function drainQueue(home, { log = console.log, now = () => new Date(), merged = {} } = {}) {
  const locations = paths(home)
  const ledger = await loadLedger(home)
  if (ledger.paused) return { state: 'paused', ...merged }
  if (await lockHolder(locations.lock)) return { state: 'busy', ...merged }
  const needsWiki = merged.added?.length || merged.requeued?.length || merged.escalated?.length
  if (!needsWiki && !nextQueued(ledger) && !pendingNotifications(ledger).length &&
      !Object.values(ledger.bugs).some(entry => entry.status === 'IN_PROGRESS')) {
    return { state: 'idle', ...merged }
  }
  // 前面的空闲检查只用于快速返回。多个轮询可能同时通过检查，只有拿到处理锁的进程能领取任务。
  const releaseWorker = await takeLock(locations.lock)
  if (!releaseWorker) return { state: 'busy', ...merged }

  const processed = []
  let config = await loadConfig(home)
  try {
    await updateLedger(home, current => {
      delete current.activity
      // 拿到唯一处理权之后才恢复残留任务，查询进程不会误判一个活跃 Agent。
      for (const entry of Object.values(current.bugs).filter(candidate => candidate.status === 'IN_PROGRESS')) {
        if ((entry.crashes || 0) < 1) Object.assign(entry, { status: 'QUEUED', crashes: (entry.crashes || 0) + 1 })
        else Object.assign(entry, { status: 'FAILED', notified: false, lastError: '修复进程两次异常中断' })
      }
    })
    if (needsWiki) await renderWiki(home, config)
    for (;;) {
      config = await loadConfig(home)
      const entry = await updateLedger(home, current => {
        if (current.paused) return null
        const candidate = nextQueued(current)
        if (!candidate) return null
        if (startedToday(current, now()) >= config.dailyLimit) {
          log(`已达每日处理上限 ${config.dailyLimit}，剩余 bug 明天继续`)
          return null
        }
        // 检查暂停、选择 Bug、登记领取在同一次台账更新中。
        current.activity = { bugId: candidate.id, phase: 'fix', runId: randomUUID() }
        candidate.status = 'IN_PROGRESS'
        return { bug: candidate, runId: current.activity.runId }
      })
      if (!entry) break
      const { bug, runId } = entry
      log(`开始处理 BUG ${bug.id}：${bug.title}`)
      const done = await processBug(home, config, bug, now, runId)
      log(`BUG ${bug.id} 结果：${done.status}${done.commit ? ` (${done.commit})` : ''}`)
      processed.push(bug.id)
      await updateLedger(home, current => { delete current.activity })
    }
    // 同一轮最多补发每个缺陷一次。失败的通知留给后续轮询，避免一次耗尽重试次数。
    const attempted = new Set()
    for (;;) {
      const entry = await updateLedger(home, current => {
        if (current.paused) return null
        const candidate = pendingNotifications(current).find(item => !attempted.has(item.id))
        if (!candidate) return null
        // 补发通知使用独立执行编号，保留原修复轮次的日志和结果。
        current.activity = { bugId: candidate.id, phase: 'notify', runId: randomUUID() }
        return { bug: candidate, runId: current.activity.runId }
      })
      if (!entry) break
      const { bug, runId } = entry
      attempted.add(bug.id)
      const done = await notifyBug(home, config, bug, now, runId)
      log(`BUG ${bug.id} 通知${done.notified ? '已发送' : '发送失败'}`)
      await updateLedger(home, current => { delete current.activity })
    }
  } finally {
    try {
      await updateLedger(home, current => { delete current.activity })
    } finally {
      await releaseWorker()
    }
  }
  return { state: 'processed', processed, ...merged }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await tick(undefined, { scheduled: true })
    if (result.state === 'unconfigured') process.exitCode = 1
  } catch (error) {
    console.error(`${new Date().toISOString()} ${error.stack || error.message}`)
    process.exitCode = 1
  }
}
