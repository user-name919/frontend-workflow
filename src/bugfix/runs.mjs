import { appendFile, mkdir, open, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { bugDir, readJson, writeJson } from './config.mjs'

const runKey = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const legacyKey = /^legacy(?:-([1-9]\d*))?$/
const chunkSize = 48 * 1024
const runsDir = (home, id) => path.join(bugDir(home, id), 'runs')

async function readOptional(file, encoding) {
  return readFile(file, encoding).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

// 台账是处理结论的来源。面板记录只保存需要展示的字段，记录失败也继续处理 Bug。
export async function recordRun(home, entry, mode, runId, now, execute) {
  if (!runId) return execute(null)
  const directory = path.join(runsDir(home, entry.id), runId)
  const file = path.join(directory, 'run.json')
  const metadata = {
    id: runId, mode, round: (entry.rounds || 0) + (mode === 'fix' ? 1 : 0), startedAt: now().toISOString()
  }
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeJson(file, metadata)
  } catch (error) {
    console.warn(`BUG-${entry.id} 无法创建本轮执行记录：${error.message}`)
    return execute(null)
  }

  let warned = false
  async function save(write) {
    try { await write() }
    catch (error) {
      if (!warned) console.warn(`BUG-${entry.id} 无法写入执行记录：${error.message}`)
      warned = true
    }
  }
  const run = {
    event: (step, details = {}) => save(() => appendFile(path.join(directory, 'events.jsonl'),
      JSON.stringify({ at: now().toISOString(), step, ...details }) + '\n')),
    logFile: attempt => path.join(directory, `agent-${attempt}.log`)
  }
  await run.event('started')
  try {
    const done = await execute(run)
    const { status, agent, summary, lastError, repo, commit, evidenceLevel, notified } = done
    const result = mode === 'fix' ? { status, agent, summary, lastError, repo, commit, evidenceLevel, notified } : { notified }
    if (mode === 'fix') {
      await save(async () => {
        const { text } = await readChunk(path.join(bugDir(home, entry.id), 'report.md'), 0)
        if (text) await appendFile(path.join(directory, 'report.md'), text, { flag: 'wx' })
      })
    }
    await save(() => writeJson(file, { ...metadata, finishedAt: now().toISOString(), result }))
    return done
  } catch (error) {
    await save(() => writeJson(file, { ...metadata, finishedAt: now().toISOString(), error: error.message }))
    throw error
  }
}

export async function listRuns(home, id, activeId) {
  const directory = bugDir(home, id)
  const names = await readdir(runsDir(home, id)).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const recorded = await Promise.all(names.filter(name => runKey.test(name)).map(name => readJson(path.join(runsDir(home, id), name, 'run.json'), null)))
  const runs = recorded.filter(Boolean).map(({ result, error, ...run }) => ({
    ...run,
    state: run.finishedAt ? (error ? 'interrupted' : 'finished') : (run.id === activeId ? 'running' : 'interrupted')
  })).sort((a, b) => b.startedAt.localeCompare(a.startedAt))

  // 老日志混写在一个文件里。已归档的旧报告可以按轮次读取，原始日志仍作为一条独立记录。
  const files = await readdir(directory).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  if (files.includes('agent.log') || (!runs.some(run => run.mode === 'fix') && files.includes('report.md'))) {
    runs.push({ id: 'legacy', mode: 'legacy', state: 'legacy' })
  }
  const knownRounds = new Set(runs.filter(run => run.mode === 'fix' && run.state === 'finished').map(run => run.round))
  const oldRounds = files.map(file => /^round-([1-9]\d*)-report\.md$/.exec(file)?.[1]).filter(Boolean).map(Number)
  for (const round of oldRounds.sort((a, b) => b - a)) {
    if (!knownRounds.has(round)) runs.push({ id: `legacy-${round}`, round, mode: 'legacy', state: 'legacy' })
  }
  return runs
}

export async function readRun(home, id, key, includeReport) {
  const legacy = legacyKey.exec(key)
  if (legacy) {
    const directory = bugDir(home, id)
    const name = legacy[1] ? `round-${legacy[1]}-report.md` : 'report.md'
    const runs = await listRuns(home, id)
    if (!runs.some(run => run.id === key)) return null
    const useReport = includeReport && (legacy[1] || !runs.some(run => run.mode === 'fix'))
    const report = useReport ? (await readChunk(path.join(directory, name), 0)).text : null
    const attempts = key === 'legacy' ? [{ attempt: 1, agent: '历史日志' }] : []
    return { events: [], attempts, report }
  }
  if (!runKey.test(key)) return null
  const directory = path.join(runsDir(home, id), key)
  const metadata = await readJson(path.join(directory, 'run.json'), null)
  if (!metadata) return null
  const lines = await readOptional(path.join(directory, 'events.jsonl'), 'utf8') || ''
  // 只解析写完换行的事件，避免正好读到写入了一半的记录。
  const events = lines.split('\n').slice(0, -1).map(line => JSON.parse(line))
  const attempts = events.filter(event => event.step === 'agent_started').map(({ attempt, agent }) => ({ attempt, agent }))
  const report = includeReport && metadata.finishedAt ? (await readChunk(path.join(directory, 'report.md'), 0)).text : null
  return { events, attempts, report, result: metadata.result, error: metadata.error }
}

export async function readRunLog(home, id, key, attempt, cursor) {
  if (key === 'legacy' && attempt === 1) return readChunk(path.join(bugDir(home, id), 'agent.log'), cursor)
  if (!runKey.test(key)) return null
  const directory = path.join(runsDir(home, id), key)
  if (!await readJson(path.join(directory, 'run.json'), null)) return null
  return readChunk(path.join(directory, `agent-${attempt}.log`), cursor)
}

async function readChunk(file, cursor) {
  const handle = await open(file, 'r').catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!handle) return { text: '', cursor: 0, omitted: false, reset: cursor > 0, hasMore: false }
  try {
    const { size } = await handle.stat()
    const reset = cursor > size
    const start = cursor == null || reset ? Math.max(0, size - chunkSize) : cursor
    const buffer = Buffer.alloc(Math.min(chunkSize, size - start))
    const { bytesRead } = buffer.length ? await handle.read(buffer, 0, buffer.length, start) : { bytesRead: 0 }
    // 文件按字节追踪。窗口切在中文字符中间时，跳过窗口开头的续字节，把结尾的半个字留给下次读。
    const continuation = byte => (byte & 0xc0) === 0x80
    let first = 0
    if ((cursor == null || reset) && start > 0) {
      while (first < bytesRead && continuation(buffer[first])) first += 1
    }
    let end = bytesRead
    let lastLead = end - 1
    while (lastLead >= first && continuation(buffer[lastLead])) lastLead -= 1
    if (lastLead >= first) {
      const byte = buffer[lastLead]
      const width = byte >= 0xf0 && byte <= 0xf4 ? 4 : byte >= 0xe0 && byte <= 0xef ? 3 : byte >= 0xc2 && byte <= 0xdf ? 2 : 1
      if (end - lastLead < width) end = lastLead
    }
    return {
      text: buffer.toString('utf8', first, end), cursor: start + end, reset,
      omitted: start > 0 && (cursor == null || reset), hasMore: start + bytesRead < size
    }
  } finally {
    await handle.close()
  }
}
