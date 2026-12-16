import { paths, readJson, writeJson } from './config.mjs'
import { withLock } from './lock.mjs'

export const FINAL_STATUSES = ['FIXED', 'NEEDS_INFO', 'NOT_FRONTEND', 'FAILED', 'MANUAL']
const REOPENABLE = new Set(['FIXED', 'NEEDS_INFO', 'NOT_FRONTEND'])

export async function loadLedger(home) {
  return readJson(paths(home).ledger, { bugs: {} })
}

export async function updateLedger(home, mutate) {
  const file = paths(home).ledger
  // 锁覆盖整次读、改、写。原子替换只负责让读者拿到完整文件。
  return withLock(`${file}.lock`, async () => {
    const ledger = await loadLedger(home)
    const result = await mutate(ledger)
    await writeJson(file, ledger)
    return result
  })
}

// 把新查询结果合并到传入的台账中，分别返回新增、重新入队和转人工的缺陷编号。
export function mergeFetched(ledger, items, { maxRounds = 2 } = {}) {
  const added = []
  const requeued = []
  const escalated = []
  for (const item of items) {
    const key = String(item.id)
    const entry = ledger.bugs[key]
    if (!entry) {
      ledger.bugs[key] = {
        id: item.id,
        title: item.title,
        productId: item.productId,
        updatedAt: item.updatedAt,
        status: 'QUEUED',
        rounds: 0,
        crashes: 0,
        notified: null,
        notifyAttempts: 0
      }
      added.push(item.id)
      continue
    }
    // 用缺陷系统的更新时间去重。仍在排队的缺陷只刷新原文，不重复创建任务。
    if (entry.status === 'IGNORED' || entry.updatedAt === item.updatedAt) continue
    if (entry.status === 'QUEUED') {
      Object.assign(entry, { updatedAt: item.updatedAt, title: item.title, productId: item.productId })
      requeued.push(item.id)
      continue
    }
    // 只有允许重开的状态才响应新反馈。达到轮次上限后保留历史并转人工，防止同一缺陷无限返修。
    if (!REOPENABLE.has(entry.status)) continue
    entry.updatedAt = item.updatedAt
    entry.title = item.title
    entry.notifyAttempts = 0
    if (entry.rounds < maxRounds) {
      entry.status = 'QUEUED'
      entry.notified = null
      requeued.push(item.id)
    } else {
      entry.status = 'MANUAL'
      entry.notified = false
      entry.lastError = `bug 单在 ${entry.rounds} 轮自动处理后仍被更新，转人工处理`
      escalated.push(item.id)
    }
  }
  return { added, requeued, escalated }
}

export function nextQueued(ledger) {
  return Object.values(ledger.bugs)
    .filter(entry => entry.status === 'QUEUED')
    .sort((left, right) => left.id - right.id)[0] || null
}

export function pendingNotifications(ledger, maxAttempts = 3) {
  return Object.values(ledger.bugs)
    .filter(entry => FINAL_STATUSES.includes(entry.status) && entry.notified === false && (entry.notifyAttempts || 0) < maxAttempts)
    .sort((left, right) => left.id - right.id)
}

export function startedToday(ledger, now = new Date()) {
  const day = now.toDateString()
  return Object.values(ledger.bugs).filter(entry => entry.startedAt && new Date(entry.startedAt).toDateString() === day).length
}
