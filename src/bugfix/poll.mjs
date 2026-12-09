#!/usr/bin/env node
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { bugDir, CONFIG_HINT, loadConfig, paths, resolveHome, writeJson } from './config.mjs'
import { fetchActiveBugs } from './fetch.mjs'
import { loadLedger, mergeFetched, nextQueued, pendingNotifications, startedToday, updateLedger } from './ledger.mjs'
import { notifyBug, processBug } from './runner.mjs'
import { renderWiki } from './wiki.mjs'

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

async function lockHolder(lockFile) {
  try {
    const { pid } = JSON.parse(await readFile(lockFile, 'utf8'))
    return alive(pid) ? pid : null
  } catch {
    return null
  }
}

async function acquireLock(lockFile) {
  await mkdir(path.dirname(lockFile), { recursive: true })
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await writeFile(lockFile, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), { flag: 'wx' })
      return true
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (await lockHolder(lockFile)) return false
      await rm(lockFile, { force: true })
    }
  }
  return false
}

// One polling tick. Everything up to the "idle" return is plain code: no agent, no tokens.
export async function tick(rawHome, dependencies = {}) {
  const home = resolveHome(rawHome)
  const log = dependencies.log || (line => console.log(`${new Date().toISOString()} ${line}`))
  const now = dependencies.now || (() => new Date())
  const config = await loadConfig(home)
  if (!config.workCode) {
    log(CONFIG_HINT)
    return { state: 'unconfigured' }
  }

  let items
  try {
    items = await fetchActiveBugs(config, dependencies.fetch)
  } catch (error) {
    log(`查询 bug 失败，本轮跳过：${error.message}`)
    return { state: 'fetch-failed' }
  }

  const locations = paths(home)
  const busy = await lockHolder(locations.lock)
  const merged = await updateLedger(home, ledger => {
    const result = mergeFetched(ledger, items, config)
    if (!busy) {
      // A run died mid-bug: retry once, then hand over to a human.
      for (const entry of Object.values(ledger.bugs).filter(candidate => candidate.status === 'IN_PROGRESS')) {
        if ((entry.crashes || 0) < 1) Object.assign(entry, { status: 'QUEUED', crashes: (entry.crashes || 0) + 1 })
        else Object.assign(entry, { status: 'FAILED', notified: false, lastError: '修复进程两次异常中断' })
      }
    }
    return result
  })
  const byId = new Map(items.map(item => [item.id, item]))
  for (const id of [...merged.added, ...merged.requeued]) {
    await writeJson(path.join(bugDir(home, id), 'bug.json'), byId.get(id))
  }
  if (merged.added.length || merged.requeued.length) {
    log(`新增 ${merged.added.length} 个、重新入队 ${merged.requeued.length} 个 bug`)
  }

  if (merged.added.length || merged.requeued.length || merged.escalated.length) await renderWiki(home, config)
  const ledger = await loadLedger(home)
  if (!nextQueued(ledger) && !pendingNotifications(ledger).length) return { state: 'idle', ...merged }
  if (busy || !await acquireLock(locations.lock)) return { state: 'busy', ...merged }

  const processed = []
  try {
    for (;;) {
      const current = await loadLedger(home)
      const entry = nextQueued(current)
      if (!entry) break
      if (startedToday(current, now()) >= config.dailyLimit) {
        log(`已达每日处理上限 ${config.dailyLimit}，剩余 bug 明天继续`)
        break
      }
      log(`开始处理 BUG ${entry.id}：${entry.title}`)
      const done = await processBug(home, config, entry, now)
      log(`BUG ${entry.id} 结果：${done.status}${done.commit ? ` (${done.commit})` : ''}`)
      processed.push(entry.id)
    }
    for (const entry of pendingNotifications(await loadLedger(home))) {
      const done = await notifyBug(home, config, entry)
      log(`BUG ${entry.id} 通知${done.notified ? '已发送' : '发送失败'}`)
    }
  } finally {
    await rm(locations.lock, { force: true })
  }
  return { state: 'processed', processed, ...merged }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await tick()
    if (result.state === 'unconfigured') process.exitCode = 1
  } catch (error) {
    console.error(`${new Date().toISOString()} ${error.stack || error.message}`)
    process.exitCode = 1
  }
}
