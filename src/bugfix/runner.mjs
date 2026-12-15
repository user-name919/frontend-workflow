import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { bugDir, paths, readJson, writeJson } from './config.mjs'
import { commandFor, isAvailable, runAgent } from './agents.mjs'
import { updateLedger } from './ledger.mjs'
import { recordRun } from './runs.mjs'
import { renderWiki, repoWikiFile } from './wiki.mjs'
import { commitOnWorktree } from './worktree.mjs'

const OUTCOMES = new Set(['FIXED', 'NEEDS_INFO', 'NOT_FRONTEND'])

async function patchEntry(home, id, patch) {
  return updateLedger(home, ledger => Object.assign(ledger.bugs[String(id)], patch))
}

function promptFor(home, directory, mode) {
  return `读取 ${path.join(paths(home).runtime, 'playbook.md')} 并严格按其执行。BUG 目录：${directory}，模式：${mode}。上下文在该目录的 context.json。`
}

function verifyNotesFile(home, repoName) {
  return path.join(paths(home).repoNotes, repoName, 'verify-notes.json')
}

// The script, not the agent, persists what was learned about running and verifying a repository.
export async function saveVerifyNotes(home, repoName, bugId, learned, now = new Date()) {
  if (!learned || typeof learned !== 'object' || Array.isArray(learned)) return false
  const file = verifyNotesFile(home, repoName)
  const notes = await readJson(file, {})
  for (const key of ['startCommand', 'port', 'login']) {
    if (learned[key] !== undefined && learned[key] !== null && learned[key] !== '') notes[key] = learned[key]
  }
  if (learned.pages && typeof learned.pages === 'object') notes.pages = { ...notes.pages, ...learned.pages }
  if (Array.isArray(learned.tips)) notes.tips = [...new Set([...(notes.tips || []), ...learned.tips.map(String)])].slice(-20)
  Object.assign(notes, { updatedAt: now.toISOString(), lastBug: bugId })
  await writeJson(file, notes)
  return true
}

// Downloads the screenshots embedded in the bug's steps so the agent can look at them.
async function fetchBugImages(directory) {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const scripts = [path.join(here, 'zeus', 'zeus-images.mjs'), path.join(here, '../../template/.ai-dev/scripts/zeus-images.mjs')]
  for (const script of scripts) {
    if (!await access(script).then(() => true, () => false)) continue
    try {
      const { zeusImages } = await import(pathToFileURL(script).href)
      const report = await zeusImages({ command: 'fetch', feature: directory, bug: await readJson(path.join(directory, 'bug.json')) })
      return {
        status: report.status,
        files: report.images.map(image => image.file),
        loginCommand: report.status === 'login_required' ? `node ${script} login ${directory}` : null
      }
    } catch (error) {
      return { status: 'incomplete', files: [], error: error.message.split('\n')[0] }
    }
  }
  return { status: 'unavailable', files: [] }
}

async function writeContext(home, config, entry, mode, run) {
  const directory = bugDir(home, entry.id)
  const locations = paths(home)
  const candidates = config.products[String(entry.productId)] || []
  const verifyNotes = {}
  for (const repo of candidates) verifyNotes[repo.name] = await readJson(verifyNotesFile(home, repo.name), null).catch(() => null)
  await mkdir(directory, { recursive: true })
  let images = null
  if (mode === 'fix') {
    await run?.event('images_started')
    images = await fetchBugImages(directory)
    await run?.event('images_finished', { status: images.status, count: images.files.length, message: images.error })
  }
  await writeJson(path.join(directory, 'context.json'), {
    mode,
    bugFile: path.join(directory, 'bug.json'),
    round: (entry.rounds || 0) + 1,
    retryHint: mode === 'fix' ? entry.retryHint || null : null,
    ledgerEntry: entry,
    workCode: config.workCode,
    notifyTo: config.notifyTo,
    images,
    candidates,
    verifyNotes,
    repoWiki: Object.fromEntries(candidates.map(repo => [repo.name, repoWikiFile(home, repo.name)])),
    prepareWorktree: `node ${path.join(locations.runtime, 'prepare-worktree.mjs')} ${entry.productId} <repo-name>`,
    notesFile: path.join(directory, 'notes.md'),
    reportFile: path.join(directory, 'report.md'),
    resultFile: path.join(directory, 'result.json'),
    notifyFile: path.join(directory, 'notify.json'),
    evidenceDir: path.join(directory, 'evidence')
  })
  return directory
}

// Runs the configured agents in priority order until one produces `outputFile`.
async function runWithFallback(home, config, entry, mode, outputFile, accept, execution) {
  const directory = await writeContext(home, config, entry, mode, execution)
  await rm(outputFile, { force: true })
  const errors = []
  let attempt = 0
  for (const agent of config.agents) {
    const template = commandFor(config, agent)
    if (!template || !await isAvailable(template[0])) {
      errors.push(`${agent}: 未安装`)
      await execution?.event('agent_skipped', { agent })
      continue
    }
    attempt += 1
    // 每次尝试都从空结果开始，备用 Agent 只能交付它自己生成的结果和报告。
    if (attempt > 1) await rm(outputFile, { force: true })
    if (mode === 'fix') await rm(path.join(directory, 'report.md'), { force: true })
    await execution?.event('agent_started', { agent, attempt })
    const run = await runAgent(template, {
      prompt: promptFor(home, directory, mode),
      cwd: directory,
      timeoutMs: config.agentTimeoutMinutes * 60000,
      logFile: execution?.logFile(attempt) || path.join(directory, 'agent.log'),
      // Helper scripts the agent runs must resolve the same state directory as this run.
      env: { ...process.env, FRONTEND_WORK_FLOW_HOME: home }
    })
    await execution?.event('checking_result', { agent, attempt })
    const output = await readJson(outputFile, null).catch(() => null)
    const problem = output ? await accept(output) : (run.timedOut ? '超时' : `未生成结果文件（退出码 ${run.code}）`)
    await execution?.event('agent_finished', { agent, attempt, message: problem })
    if (!problem) return { agent, output }
    errors.push(`${agent}: ${problem}`)
  }
  return { agent: null, output: null, error: errors.join('；') }
}

async function writeFallbackReport(home, entry, text) {
  const directory = bugDir(home, entry.id)
  await mkdir(directory, { recursive: true })
  await writeFile(path.join(directory, 'report.md'), `BUG ${entry.id}「${entry.title}」未能自动处理。\n原因：${text}\n请人工处理。\n`)
}

export async function processBug(home, config, entry, now = () => new Date(), runId) {
  const done = await recordRun(home, entry, 'fix', runId, now, run => handleBug(home, config, entry, now, run))
  await renderWiki(home, config)
  return done
}

async function handleBug(home, config, entry, now, run) {
  const candidates = config.products[String(entry.productId)] || []
  const directory = bugDir(home, entry.id)
  if (entry.rounds) {
    // 保留上一轮报告和结果，执行中的 Agent 会继续使用原有文件名。
    for (const file of ['report.md', 'result.json']) {
      const previous = await readFile(path.join(directory, file)).catch(error => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      if (previous) await writeFile(path.join(directory, `round-${entry.rounds}-${file}`), previous)
    }
  }
  if (!candidates.length) {
    const reason = `productId ${entry.productId} 未配置仓库映射。在对应仓库执行：frontend-work-flow bugfix add-repo --product ${entry.productId} --path .`
    await writeFallbackReport(home, entry, reason)
    return patchEntry(home, entry.id, { status: 'NEEDS_INFO', lastError: reason, notified: false, rounds: (entry.rounds || 0) + 1, finishedAt: now().toISOString() })
  }
  await patchEntry(home, entry.id, { status: 'IN_PROGRESS', startedAt: now().toISOString(), lastError: null })
  const resultFile = path.join(bugDir(home, entry.id), 'result.json')
  const { agent, output, error } = await runWithFallback(home, config, entry, 'fix', resultFile, async result => {
    if (!OUTCOMES.has(result.outcome)) return `result.json outcome 无效：${result.outcome}`
    if (result.outcome !== 'FIXED') return null
    const repo = candidates.find(candidate => candidate.name === result.repo)
    if (!repo) return `result.json repo 不在候选仓库中：${result.repo}`
    return await commitOnWorktree(home, repo, result.commit) ? null : `commit ${result.commit} 不在 autofix 分支上`
  }, run)

  const base = { rounds: (entry.rounds || 0) + 1, finishedAt: now().toISOString(), notifyAttempts: 0, retryHint: null }
  if (!output) {
    await writeFallbackReport(home, entry, error)
    return patchEntry(home, entry.id, { ...base, status: 'FAILED', lastError: error, notified: false })
  }
  const notesSaved = output.repo && candidates.some(candidate => candidate.name === output.repo)
    ? await saveVerifyNotes(home, output.repo, entry.id, output.verify, now())
    : false
  return patchEntry(home, entry.id, {
    ...base,
    notesSaved,
    status: output.outcome,
    agent,
    repo: output.repo || null,
    repoPath: candidates.find(candidate => candidate.name === output.repo)?.path || null,
    commit: output.commit || null,
    evidenceLevel: output.evidenceLevel ?? null,
    summary: output.summary || null,
    notified: output.notified === true
  })
}

export async function notifyBug(home, config, entry, now = () => new Date(), runId) {
  return recordRun(home, entry, 'notify', runId, now, async run => {
    const notifyFile = path.join(bugDir(home, entry.id), 'notify.json')
    const { output } = await runWithFallback(home, config, entry, 'notify', notifyFile,
      async result => result.notified === true ? null : '未确认发送成功', run)
    return patchEntry(home, entry.id, { notified: Boolean(output), notifyAttempts: (entry.notifyAttempts || 0) + 1 })
  })
}
