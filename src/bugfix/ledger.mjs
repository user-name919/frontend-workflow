import { paths, readJson, writeJson } from './config.mjs'

export const FINAL_STATUSES = ['FIXED', 'NEEDS_INFO', 'NOT_FRONTEND', 'FAILED', 'MANUAL']
const REOPENABLE = new Set(['FIXED', 'NEEDS_INFO', 'NOT_FRONTEND'])

export async function loadLedger(home) {
  return readJson(paths(home).ledger, { bugs: {} })
}

export async function updateLedger(home, mutate) {
  const ledger = await loadLedger(home)
  const result = await mutate(ledger)
  await writeJson(paths(home).ledger, ledger)
  return result
}

// Pure merge of freshly fetched bugs into the ledger. Returns the ids that need work.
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
    if (entry.updatedAt === item.updatedAt || !REOPENABLE.has(entry.status)) continue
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
