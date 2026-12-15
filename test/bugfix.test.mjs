import assert from 'node:assert/strict'
import { execFile as execFileCallback, spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { runBugfixCli } from '../src/bugfix/cli.mjs'
import { applyFix, previewFix } from '../src/bugfix/apply-fix.mjs'
import { changeBug, registerRepo, setPaused } from '../src/bugfix/control.mjs'
import { startDashboardServer, showWeb } from '../src/bugfix/dashboard.mjs'
import { bugDir, loadConfig, updateConfig } from '../src/bugfix/config.mjs'
import { fetchActiveBugs } from '../src/bugfix/fetch.mjs'
import { chooseFolder } from '../src/bugfix/folder-picker.mjs'
import { loadLedger, mergeFetched, updateLedger } from '../src/bugfix/ledger.mjs'
import { drainQueue, tick } from '../src/bugfix/poll.mjs'
import { buildPlist, buildSchtasksArgs, installRuntime } from '../src/bugfix/scheduler.mjs'

const execFile = promisify(execFileCallback)
const bug = (id, extra = {}) => ({ id, productId: 129, title: `【模块】bug ${id}`, steps: '<p>步骤</p>', status: 'active', assigneeWorkCode: '409607', updatedAt: '2026-11-30 14:37:49', ...extra })
const respond = (items, nextAfterId = null) => ({ ok: true, json: async () => ({ code: 200, message: '成功', data: { items, nextAfterId } }) })

async function makeHome() {
  return realpath(await mkdtemp(path.join(os.tmpdir(), 'bugfix-home-')))
}

async function makeRepo() {
  const repo = await realpath(await mkdtemp(path.join(os.tmpdir(), 'bugfix-repo-')))
  const git = (...args) => execFile('git', args, { cwd: repo })
  await git('init', '-b', 'main')
  await git('config', 'user.email', 'test@example.com')
  await git('config', 'user.name', 'Test')
  await writeFile(path.join(repo, 'app.js'), 'export const broken = true\n')
  await git('add', '.')
  await git('commit', '-m', 'init')
  return repo
}

// Stand-in for codex/cursor/claude: reads the context the runner wrote and behaves per FAKE_MODE.
const FAKE_AGENT = `
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
const directory = process.argv[2].match(/BUG 目录：(.+?)，模式/)[1]
const context = JSON.parse(readFileSync(path.join(directory, 'context.json'), 'utf8'))
appendFileSync(path.join(path.dirname(directory), 'calls.log'), context.mode + ':' + path.basename(directory) + '\\n')
if (context.mode === 'notify') {
  writeFileSync(context.notifyFile, JSON.stringify({ notified: true }))
} else if (process.env.FAKE_MODE === 'backend') {
  writeFileSync(context.reportFile, '非前端问题')
  writeFileSync(context.resultFile, JSON.stringify({ outcome: 'NOT_FRONTEND', repo: null, notified: true }))
} else if (process.env.FAKE_MODE !== 'silent') {
  const repo = context.candidates[0]
  const command = context.prepareWorktree.replace('<repo-name>', repo.name).split(' ')
  const worktree = JSON.parse(execFileSync(command[0], command.slice(1), { encoding: 'utf8' })).path
  const suffix = context.round > 1 ? ' round ' + context.round : ''
  writeFileSync(path.join(worktree, 'app.js'), 'export const broken = false // ' + path.basename(directory) + suffix + '\\n')
  execFileSync('git', ['commit', '-am', 'fix(bug): repair'], { cwd: worktree })
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: worktree, encoding: 'utf8' }).trim()
  writeFileSync(context.reportFile, '已修复')
  writeFileSync(context.resultFile, JSON.stringify({ outcome: 'FIXED', repo: repo.name, commit, evidenceLevel: 1, notified: process.env.FAKE_MODE !== 'unnotified', verify: { startCommand: 'npm run dev', port: 5174, pages: { [path.basename(directory)]: '/page' }, tips: ['代理指向测试环境'] } }))
}
`

async function configure(home, repo) {
  const agent = path.join(home, 'fake-agent.mjs')
  await writeFile(agent, FAKE_AGENT)
  await installRuntime(home)
  await updateConfig(home, user => {
    Object.assign(user, {
      workCode: '409607',
      agents: ['missing', 'fake'],
      agentCommands: { missing: ['definitely-not-installed-cli', '{prompt}'], fake: [process.execPath, agent, '{prompt}'] },
      products: repo ? { 129: [{ name: 'app', path: repo, baseBranch: 'main', modules: '' }] } : {}
    })
  })
}

const calls = async home => (await readFile(path.join(home, 'bugs', 'calls.log'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean)
const quiet = { log: () => {} }

test('fetch follows nextAfterId, deduplicates, and rejects non-200 payloads', async () => {
  const config = { ...(await loadConfig(await makeHome())), workCode: '409607' }
  const urls = []
  const pages = [respond([bug(1), bug(2)], 2), respond([bug(2), bug(3), { id: null, title: 'x' }])]
  const items = await fetchActiveBugs(config, async url => { urls.push(String(url)); return pages.shift() })
  assert.deepEqual(items.map(item => item.id), [1, 2, 3])
  assert.match(urls[0], /assigneeWorkCode=409607&status=active&pageSize=50$/)
  assert.match(urls[1], /afterId=2$/)

  await assert.rejects(fetchActiveBugs(config, async () => ({ ok: true, json: async () => ({ code: 500, message: 'boom' }) })), /code 500/)
})

test('ledger merge queues new bugs once and reopens updated ones up to the round limit', () => {
  const ledger = { bugs: {} }
  assert.deepEqual(mergeFetched(ledger, [bug(1)]).added, [1])
  assert.deepEqual(mergeFetched(ledger, [bug(1)]), { added: [], requeued: [], escalated: [] })

  Object.assign(ledger.bugs[1], { status: 'NEEDS_INFO', rounds: 1 })
  assert.deepEqual(mergeFetched(ledger, [bug(1)]).requeued, [])
  assert.deepEqual(mergeFetched(ledger, [bug(1, { updatedAt: '2026-12-01 10:00:00' })]).requeued, [1])

  Object.assign(ledger.bugs[1], { status: 'FIXED', rounds: 2 })
  assert.deepEqual(mergeFetched(ledger, [bug(1, { updatedAt: '2026-12-02 10:00:00' })]).escalated, [1])
  assert.equal(ledger.bugs[1].status, 'MANUAL')
})

test('tick without a work code asks for configuration and never calls the API', async () => {
  const lines = []
  const result = await tick(await makeHome(), { log: line => lines.push(line), fetch: async () => assert.fail('must not fetch') })
  assert.equal(result.state, 'unconfigured')
  assert.match(lines.join('\n'), /bugfix config --work-code/)
})

test('an empty bug list is idle and starts no agent', async () => {
  const home = await makeHome()
  await configure(home, await makeRepo())
  assert.equal((await tick(home, { ...quiet, fetch: async () => respond([]) })).state, 'idle')
  assert.deepEqual(await calls(home), [])
})

test('a new bug is fixed in the worktree, committed, and not reprocessed on the next poll', async () => {
  const home = await makeHome()
  const repo = await makeRepo()
  await configure(home, repo)
  const fetch = async () => respond([bug(255625)])

  const first = await tick(home, { ...quiet, fetch })
  assert.deepEqual(first.processed, [255625])
  const entry = (await loadLedger(home)).bugs[255625]
  assert.equal(entry.status, 'FIXED')
  assert.equal(entry.agent, 'fake')
  assert.equal(entry.notified, true)

  // The developer's checkout is untouched; the fix lives on the autofix branch.
  assert.equal(await readFile(path.join(repo, 'app.js'), 'utf8'), 'export const broken = true\n')
  assert.equal((await execFile('git', ['status', '--porcelain'], { cwd: repo })).stdout, '')
  const log = (await execFile('git', ['log', '--format=%H', 'autofix/main'], { cwd: repo })).stdout
  assert.match(log, new RegExp(entry.commit))
  assert.equal(JSON.parse(await readFile(path.join(bugDir(home, 255625), 'bug.json'), 'utf8')).id, 255625)
  const context = JSON.parse(await readFile(path.join(bugDir(home, 255625), 'context.json'), 'utf8'))
  assert.deepEqual(context.images, { status: 'ready', files: [], loginCommand: null })
  await access(path.join(home, 'runtime', 'zeus', 'lib', 'zeus-browser.mjs'))

  assert.equal((await tick(home, { ...quiet, fetch })).state, 'idle')
  assert.deepEqual(await calls(home), ['fix:BUG-255625'])
})

test('bugs are handled one at a time in id order and a missed notification is resent by a notify session', async () => {
  const home = await makeHome()
  await configure(home, await makeRepo())
  process.env.FAKE_MODE = 'unnotified'
  try {
    await tick(home, { ...quiet, fetch: async () => respond([bug(9), bug(7)]) })
  } finally {
    delete process.env.FAKE_MODE
  }
  assert.deepEqual(await calls(home), ['fix:BUG-7', 'fix:BUG-9', 'notify:BUG-7', 'notify:BUG-9'])
  const { bugs } = await loadLedger(home)
  assert.equal(bugs[7].notified, true)
  assert.equal(bugs[9].status, 'FIXED')
  assert.notEqual(bugs[7].commit, bugs[9].commit)

  // What bug 7 learned about running the repository is handed to bug 9 by the script.
  assert.equal(bugs[7].notesSaved, true)
  const context = JSON.parse(await readFile(path.join(bugDir(home, 9), 'context.json'), 'utf8'))
  assert.equal(context.verifyNotes.app.port, 5174)
  const notes = JSON.parse(await readFile(path.join(home, 'repos', 'app', 'verify-notes.json'), 'utf8'))
  assert.deepEqual(Object.keys(notes.pages), ['BUG-7', 'BUG-9'])
  assert.deepEqual(notes.tips, ['代理指向测试环境'])

  // The wiki shows the same knowledge to humans and keeps what they write below the marker.
  const page = path.join(home, 'wiki', 'app.md')
  assert.equal(context.repoWiki.app, page)
  const before = await readFile(page, 'utf8')
  assert.match(before, /启动命令：`npm run dev`/)
  assert.match(before, /\| 9 \| 【模块】bug 9 \| 已修复 \|/)
  await writeFile(page, `${before.slice(0, before.indexOf('## 人工备注'))}## 人工备注\n\n端口其实是 8080\n`)
  await runBugfixCli(['wiki'], { home, stdout: () => {}, launch: false })
  assert.match(await readFile(page, 'utf8'), /## 人工备注\n\n端口其实是 8080\n$/)
  assert.match(await readFile(path.join(home, 'wiki', 'index.md'), 'utf8'), /共 2 个 bug：已修复 2（其中实际运行验证过 2）/)
})

test('non-frontend, unmapped product, and agent failure end in reported states without code changes', async () => {
  const home = await makeHome()
  const repo = await makeRepo()
  await configure(home, repo)

  process.env.FAKE_MODE = 'backend'
  await tick(home, { ...quiet, fetch: async () => respond([bug(1)]) })
  process.env.FAKE_MODE = 'silent'
  try {
    await tick(home, { ...quiet, fetch: async () => respond([bug(1), bug(2), bug(3, { productId: 999 })]) })
  } finally {
    delete process.env.FAKE_MODE
  }

  const { bugs } = await loadLedger(home)
  assert.equal(bugs[1].status, 'NOT_FRONTEND')
  assert.equal(bugs[2].status, 'FAILED')
  assert.match(bugs[2].lastError, /missing: 未安装；fake: 未生成结果文件/)
  assert.equal(bugs[3].status, 'NEEDS_INFO')
  assert.match(await readFile(path.join(bugDir(home, 3), 'report.md'), 'utf8'), /add-repo --product 999/)
})

test('a result claiming a commit that is not on the autofix branch is rejected', async () => {
  const home = await makeHome()
  await configure(home, await makeRepo())
  const liar = path.join(home, 'liar.mjs')
  await writeFile(liar, `
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
const directory = process.argv[2].match(/BUG 目录：(.+?)，模式/)[1]
const context = JSON.parse(readFileSync(path.join(directory, 'context.json'), 'utf8'))
if (context.mode === 'fix') writeFileSync(context.resultFile, JSON.stringify({ outcome: 'FIXED', repo: 'app', commit: 'deadbeefdeadbeef', notified: true }))
`)
  await updateConfig(home, user => { user.agents = ['liar']; user.agentCommands.liar = [process.execPath, liar, '{prompt}'] })
  await tick(home, { ...quiet, fetch: async () => respond([bug(5)]) })
  const entry = (await loadLedger(home)).bugs[5]
  assert.equal(entry.status, 'FAILED')
  assert.match(entry.lastError, /不在 autofix 分支上/)
})

test('a live lock makes the tick enqueue only', async () => {
  const home = await makeHome()
  await configure(home, await makeRepo())
  await mkdir(path.join(home, 'bugs'), { recursive: true })
  await writeFile(path.join(home, 'bugs', 'lock.json'), JSON.stringify({ pid: process.pid }))
  const result = await tick(home, { ...quiet, fetch: async () => respond([bug(4)]) })
  assert.equal(result.state, 'busy')
  assert.equal((await loadLedger(home)).bugs[4].status, 'QUEUED')
  assert.deepEqual(await calls(home), [])
})

test('cli stores the work code, maps a repository, and reorders agents', async () => {
  const home = await makeHome()
  const repo = await makeRepo()
  const lines = []
  const options = { home, stdout: line => lines.push(line) }
  await runBugfixCli(['config'], options)
  assert.match(lines.join('\n'), /尚未配置工号/)
  await runBugfixCli(['config', '--work-code', '409607'], options)
  await runBugfixCli(['add-repo', '--product', '129', '--path', repo, '--modules', '考点地图'], options)
  await runBugfixCli(['use', 'cursor'], options)

  const config = await loadConfig(home)
  assert.equal(config.workCode, '409607')
  assert.equal(config.notifyTo, '409607')
  assert.deepEqual(config.agents, ['cursor', 'codex', 'claude'])
  assert.deepEqual(config.products[129], [{ name: path.basename(repo), path: repo, baseBranch: 'main', modules: '考点地图' }])
})

test('scheduler definitions for macOS and Windows carry the interval and script', () => {
  const plist = buildPlist({ node: '/usr/bin/node', script: '/home/a&b/poll.mjs', intervalSeconds: 300, logFile: '/tmp/poll.log', env: { PATH: '/bin' } })
  assert.match(plist, /<key>StartInterval<\/key><integer>300<\/integer>/)
  assert.match(plist, /<string>\/home\/a&amp;b\/poll\.mjs<\/string>/)
  assert.deepEqual(buildSchtasksArgs({ node: 'C:\\node.exe', script: 'C:\\x\\poll.mjs', minutes: 5 }),
    ['/Create', '/F', '/SC', 'MINUTE', '/MO', '5', '/TN', 'FrontendWorkFlowBugfix', '/TR', '"C:\\node.exe" "C:\\x\\poll.mjs"'])
})

test('pause stops scheduled queries and task claims, manual queries still enqueue, and ignored bugs stay ignored', async () => {
  const home = await makeHome()
  await configure(home)
  await setPaused(home, true)
  let queries = 0
  const fetch = async () => respond([bug(8, { updatedAt: String(++queries) })])
  assert.equal((await tick(home, { ...quiet, fetch })).state, 'paused')
  assert.equal(queries, 0)
  assert.equal((await tick(home, { ...quiet, fetch, forceQuery: true })).state, 'paused')
  assert.equal((await loadLedger(home)).bugs[8].status, 'QUEUED')
  await changeBug(home, '8', 'ignore')
  await tick(home, { ...quiet, fetch, forceQuery: true })
  assert.equal((await loadLedger(home)).bugs[8].status, 'IGNORED')
  await changeBug(home, '8', 'unignore')
  assert.equal((await loadLedger(home)).bugs[8].status, 'QUEUED')
})

test('retry keeps the previous report and sends the dashboard hint to the next agent', async () => {
  const home = await makeHome()
  await configure(home, await makeRepo())
  await tick(home, { ...quiet, fetch: async () => respond([bug(6)]) })
  await changeBug(home, '6', 'retry', '从测试首页进入')
  await drainQueue(home, quiet)
  const directory = bugDir(home, 6)
  const context = JSON.parse(await readFile(path.join(directory, 'context.json'), 'utf8'))
  assert.equal(context.retryHint, '从测试首页进入')
  assert.equal(await readFile(path.join(directory, 'round-1-report.md'), 'utf8'), '已修复')
  assert.equal((await loadLedger(home)).bugs[6].rounds, 2)
})

test('repository registration updates the same mapping, appends a second repository, and keeps products separate', async () => {
  const home = await makeHome()
  const repoPath = await makeRepo()
  await registerRepo(home, { product: '129', repoPath, name: 'first', modules: 'old' })
  await registerRepo(home, { product: '130', repoPath, name: 'first', modules: 'other product' })
  await registerRepo(home, { product: '129', repoPath, name: 'first', modules: 'updated' })
  await registerRepo(home, { product: '129', repoPath: await makeRepo(), name: 'second' })
  const { products } = await loadConfig(home)
  assert.deepEqual(products[129].map(({ name, modules }) => [name, modules]), [['first', 'updated'], ['second', '']])
  assert.deepEqual(products[130].map(({ name, modules }) => [name, modules]), [['first', 'other product']])
})

test('native folder selectors preserve spaces and Chinese paths and return null on cancel', async () => {
  const macFolder = '/Users/test/业务 仓库/'
  assert.equal(await chooseFolder('darwin', async file => {
    assert.equal(file, '/usr/bin/osascript')
    return { stdout: macFolder + '\n' }
  }), macFolder)
  const windowsFolder = String.raw`C:\项目\业务 仓库`
  assert.equal(await chooseFolder('win32', async (file, args) => {
    assert.equal(file, 'powershell.exe')
    assert.match(Buffer.from(args.at(-1), 'base64').toString('utf16le'), /FolderBrowserDialog/)
    return { stdout: windowsFolder + '\r\n' }
  }), windowsFolder)
  assert.equal(await chooseFolder('darwin', async () => ({ stdout: '\n' })), null)
  await assert.rejects(chooseFolder('linux'), /手动填写/)
})

test('dashboard session protects local data, writes, and the native folder picker', async t => {
  const home = await makeHome()
  const repoPath = await makeRepo()
  let selections = 0
  const { address, token, server } = await startDashboardServer(home, {
    scheduler: async () => false,
    pickFolder: async () => selections++ === 0 ? repoPath : null
  })
  t.after(() => { server.close(); server.closeAllConnections() })
  const headers = { 'x-dashboard-token': token, 'content-type': 'application/json' }
  const pause = origin => fetch(address + '/api/pause', {
    method: 'POST', headers: { ...headers, origin }, body: JSON.stringify({ paused: true })
  })
  assert.match(await (await fetch(address)).text(), /Bug 自愈/)
  assert.equal((await fetch(address + '/api/state')).status, 403)
  assert.equal((await pause('http://example.com')).status, 403)
  assert.equal((await pause(address)).status, 200)
  const state = await (await fetch(address + '/api/state', { headers })).json()
  assert.equal(state.paused, true)
  assert.equal(state.configured, false)
  assert.equal(Object.hasOwn(state, 'api'), false)
  const picker = origin => fetch(address + '/api/repositories/pick-folder', {
    method: 'POST', headers: { ...headers, origin }, body: '{}'
  })
  assert.equal((await picker('http://example.com')).status, 403)
  assert.deepEqual(await (await picker(address)).json(), { repoPath })
  assert.deepEqual(await (await picker(address)).json(), { repoPath: null })
  assert.deepEqual((await loadConfig(home)).products, {})
})

test('showWeb starts a detached service and reuses its URL', async t => {
  const home = await makeHome()
  const url = await showWeb(home, { open: false })
  const session = JSON.parse(await readFile(path.join(home, 'dashboard.json'), 'utf8'))
  t.after(() => process.kill(session.pid))
  const messages = []
  await runBugfixCli(['showWeb'], { home, launch: false, stdout: value => messages.push(value) })
  assert.deepEqual(messages, [url])
})

test('dashboard exposes a running attempt, streams only new output, then preserves both fix rounds', { timeout: 15000 }, async t => {
  const home = await makeHome()
  await configure(home, await makeRepo())
  const wire = await startDashboardServer(home, { scheduler: async () => false })
  t.after(() => new Promise(resolve => wire.server.close(resolve)))
  const gate = path.join(home, 'release-agent')
  const agentFile = path.join(home, 'streaming-agent.mjs')
  await writeFile(agentFile, `
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
const { round, mode } = JSON.parse(readFileSync('context.json', 'utf8'))
if (process.argv[2] === 'fallback') {
  console.log('备用之前的输出')
  process.exitCode = 1
} else if (mode === 'notify') {
  writeFileSync('notify.json', JSON.stringify({ notified: true }))
} else {
  console.log('正在分析第 ' + round + ' 轮')
  while (!existsSync(path.join('..', '..', 'release-agent'))) await delay(20)
  console.log('分析结束')
  writeFileSync('report.md', '第 ' + round + ' 轮报告')
  writeFileSync('result.json', JSON.stringify({ outcome: 'NOT_FRONTEND', notified: false }))
}
`)
  await updateConfig(home, user => {
    user.agents = ['fallback', 'stream']
    user.agentCommands = {
      fallback: [process.execPath, agentFile, 'fallback'],
      stream: [process.execPath, agentFile, 'stream']
    }
  })
  const base = '/api/bugs/813/runs'
  const endpoint = name => fetch(wire.address + name, { headers: { 'x-dashboard-token': wire.token } })
  const get = async name => (await endpoint(name)).json()
  const processing = tick(home, { ...quiet, fetch: async () => respond([bug(813)]) })
  try {
    let run, first
    for (let i = 0; i < 120; i += 1) {
      const { runs = [] } = await get(base)
      run = runs[0]
      if (run?.state === 'running') {
        first = await get(`${base}/${run.id}/log?attempt=2`)
        if (first.text.includes('正在分析第 1 轮')) break
      }
      await delay(30)
    }
    assert.equal(run?.state, 'running')
    assert.match(first?.text, /正在分析第 1 轮/)
    assert.equal((await fetch(wire.address + base)).status, 403)
    assert.equal((await endpoint(`${base}/${run.id}/log?attempt=2&cursor=-1`)).status, 400)
    const live = await get(`${base}/${run.id}?report=1`)
    assert.equal(live.report, null)
    assert.deepEqual(live.attempts.map(item => item.agent), ['fallback', 'stream'])
    assert.ok(live.events.some(event => event.step === 'agent_finished' && event.message))
    const failedLog = await get(`${base}/${run.id}/log?attempt=1`)
    assert.match(failedLog.text, /备用之前的输出/)
    assert.doesNotMatch(first.text, /备用之前的输出/)
    await writeFile(gate, '')
    await processing
    const tail = await get(`${base}/${run.id}/log?attempt=2&cursor=${first.cursor}`)
    assert.equal(tail.text, '分析结束\n')
    assert.equal((await get(base)).runs.find(item => item.mode === 'notify').state, 'finished')

    await changeBug(home, 813, 'retry')
    await drainQueue(home, quiet)
    const fixes = (await get(base)).runs.filter(item => item.mode === 'fix')
    assert.deepEqual(fixes.map(item => item.round), [2, 1])
    assert.equal((await get(`${base}/${fixes[0].id}?report=1`)).report, '第 2 轮报告')
    const original = await get(`${base}/${run.id}?report=1`)
    assert.equal(original.report, '第 1 轮报告')
    assert.equal(original.result.status, 'NOT_FRONTEND')
  } finally {
    await writeFile(gate, '')
    await processing
  }
})

test('showWeb replaces an idle service whose API predates folder selection', async t => {
  const home = await makeHome()
  const old = spawn(process.execPath, ['-e', `
    const http = require('node:http')
    const server = http.createServer((request, response) => response.end('{"ok":true}'))
    server.listen(0, '127.0.0.1', () => console.log(server.address().port))
  `])
  t.after(() => old.kill())
  const [port] = await once(old.stdout, 'data')
  const file = path.join(home, 'dashboard.json')
  await writeFile(file, JSON.stringify({ address: 'http://127.0.0.1:' + String(port).trim(), token: 'test', pid: old.pid }))
  const upgraded = await showWeb(home, { open: false })
  const session = JSON.parse(await readFile(file, 'utf8'))
  t.after(() => process.kill(session.pid))
  assert.notEqual(session.pid, old.pid)
  assert.match(upgraded, /^http:\/\/127\.0\.0\.1:\d+\/#/)
  assert.equal(await showWeb(home, { open: false }), upgraded)
})

test('applying a fix preserves unrelated local files and rejects stale targets', async () => {
  const home = await makeHome()
  const repo = await makeRepo()
  await configure(home, repo)
  const git = (...args) => execFile('git', args, { cwd: repo })
  await writeFile(path.join(repo, 'local.txt'), 'base')
  await git('add', 'local.txt')
  await git('commit', '-m', 'track a separate file')
  await tick(home, { ...quiet, fetch: async () => respond([bug(7)]) })
  const initial = await previewFix(home, '7')
  assert.equal(initial.blocked, null)
  await writeFile(path.join(repo, 'dirty.txt'), 'unsaved')
  await writeFile(path.join(repo, 'local.txt'), 'my local edit')
  await git('commit', '--allow-empty', '-m', 'my work')
  await assert.rejects(applyFix(home, '7', initial), /已变化/)
  const preview = await previewFix(home, '7')
  assert.equal(preview.blocked, null)
  assert.equal(preview.localChanges, 2)
  const beforeApply = (await git('status', '--porcelain')).stdout
  const { application } = await applyFix(home, '7', preview)
  assert.equal(application.status, 'applied')
  assert.equal((await git('rev-parse', 'HEAD^')).stdout.trim(), preview.head)
  assert.equal((await git('status', '--porcelain')).stdout, beforeApply)
  assert.equal(await readFile(path.join(repo, 'dirty.txt'), 'utf8'), 'unsaved')
  assert.equal(await readFile(path.join(repo, 'local.txt'), 'utf8'), 'my local edit')
  assert.match(await readFile(path.join(repo, 'app.js'), 'utf8'), /broken = false/)
  assert.match((await previewFix(home, '7')).blocked, /已经在目标分支/)
  assert.equal((await loadLedger(home)).bugs[7].applications.at(-1).newCommit, application.newCommit)
})

test('web application protects files added by the fix, including local ignored files', async () => {
  const home = await makeHome()
  const repo = await makeRepo()
  await configure(home, repo)
  await tick(home, { ...quiet, fetch: async () => respond([bug(8)]) })
  const fixCheckout = path.join(home, 'worktrees', 'app')
  const git = (cwd, ...args) => execFile('git', args, { cwd })
  const filename = 'config with spaces.txt'
  await writeFile(path.join(fixCheckout, filename), 'auto fix')
  await git(fixCheckout, 'add', filename)
  await git(fixCheckout, 'commit', '-m', 'add a file')
  const commit = (await git(fixCheckout, 'rev-parse', 'HEAD')).stdout.trim()
  await updateLedger(home, ledger => { ledger.bugs[8].commit = commit })

  await writeFile(path.join(repo, filename), 'local file')
  const ordinary = await previewFix(home, '8')
  assert.equal(ordinary.blocked, null)
  const blocked = await applyFix(home, '8', ordinary)
  assert.equal(blocked.application.status, 'failed')
  assert.match(blocked.application.error, /config with spaces\.txt/)
  await writeFile(path.join(repo, '.git', 'info', 'exclude'), filename + '\n')
  const target = await previewFix(home, '8')
  assert.equal(target.blocked, null)
  const { application, conflict } = await applyFix(home, '8', target)
  assert.equal(conflict, undefined)
  assert.equal(application.status, 'failed')
  assert.match(application.error, /config with spaces\.txt/)
  assert.equal(await readFile(path.join(repo, filename), 'utf8'), 'local file')
  assert.equal((await git(repo, 'rev-parse', 'HEAD')).stdout.trim(), target.head)
})

test('same-file local changes merge by content and keep their original staging', async t => {
  const contents = (first, middle, last) => [first, 'one', 'two', 'three', middle, 'four', 'five', 'six', last, ''].join('\n')
  const base = contents('first', 'middle', 'last')
  const fixed = contents('fix', 'middle', 'last')
  const scenarios = ['merge', 'staged conflict', 'unstaged conflict']
  if (process.platform !== 'win32') scenarios.push('branch update rejected')
  for (const scenario of scenarios) {
    await t.test(scenario, async () => {
      const home = await makeHome()
      const repo = await makeRepo()
      const git = async (...args) => (await execFile('git', args, { cwd: repo })).stdout
      await writeFile(path.join(repo, 'app.js'), base)
      await git('commit', '-am', 'prepare separate sections')
      await configure(home, repo)
      const fake = FAKE_AGENT.replace(
        "'export const broken = false // ' + path.basename(directory) + suffix + '\\n'",
        JSON.stringify(fixed)
      )
      await writeFile(path.join(home, 'fake-agent.mjs'), fake)
      await tick(home, { ...quiet, fetch: async () => respond([bug(98)]) })

      const staged = contents(scenario === 'staged conflict' ? 'local staged' : 'first', 'staged', 'last')
      const unstaged = contents(scenario === 'unstaged conflict' ? 'local unstaged' : staged.split('\n')[0], 'staged', 'unstaged')
      const targetFile = path.join(repo, 'app.js')
      await writeFile(targetFile, staged)
      await git('add', 'app.js')
      await writeFile(targetFile, unstaged)
      if (scenario === 'branch update rejected') {
        // Git 完成文件写入后拒绝推进分支，触发反向补丁恢复暂存区和工作目录。
        const hook = path.join(repo, '.git', 'hooks', 'reference-transaction')
        await writeFile(hook, [
          '#!/bin/sh',
          'test "$1" = prepared || exit 0',
          'while read old_oid new_oid ref; do',
          '  test "$ref" != refs/heads/main || exit 1',
          'done',
          'exit 0'
        ].join('\n') + '\n', { mode: 0o755 })
      }
      const target = await previewFix(home, '98')
      assert.equal(target.blocked, null)
      assert.equal(target.localChanges, 1)
      const { application, conflict } = await applyFix(home, '98', target)
      if (scenario === 'merge') {
        assert.equal(application.status, 'applied')
        assert.equal(await git('show', 'HEAD:app.js'), fixed)
        assert.equal(await git('show', ':app.js'), contents('fix', 'staged', 'last'))
        assert.equal(await readFile(targetFile, 'utf8'), contents('fix', 'staged', 'unstaged'))
        assert.equal(await git('status', '--porcelain'), 'MM app.js\n')
      } else {
        if (scenario === 'branch update rejected') {
          assert.equal(application.status, 'failed')
          assert.match(application.error, /reference update|transaction/i)
        } else {
          assert.equal(application.status, 'conflict')
          assert.equal(application.conflictSource, scenario === 'staged conflict' ? 'index' : 'worktree')
          assert.deepEqual(conflict.files, ['app.js'])
        }
        assert.equal((await git('rev-parse', 'HEAD')).trim(), target.head)
        assert.equal(await git('show', ':app.js'), staged)
        assert.equal(await readFile(targetFile, 'utf8'), unstaged)
      }
      assert.equal(await git('for-each-ref', 'refs/bugfix/apply-backups'), '')
    })
  }
})

test('web application analyzes a temporary checkout conflict and preserves the target files', async t => {
  const home = await makeHome()
  const repo = await makeRepo()
  await configure(home, repo)
  await tick(home, { ...quiet, fetch: async () => respond([bug(9)]) })
  const git = async (...args) => (await execFile('git', args, { cwd: repo })).stdout.trim()
  await writeFile(path.join(repo, 'app.js'), 'export const broken = "my change"\n')
  await git('commit', '-am', 'my change')
  await writeFile(path.join(repo, 'notes.txt'), 'keep these notes')
  let resumeAnalysis
  const analyze = conflict => new Promise(resolve => {
    resumeAnalysis = () => resolve(conflict.diff.includes('my change') && conflict.diff.includes('BUG-9') ? '双方改了同一行' : '')
  })
  const { address, token, server } = await startDashboardServer(home, { scheduler: async () => false, analyze })
  t.after(() => { server.close(); server.closeAllConnections() })
  const headers = { 'x-dashboard-token': token, 'content-type': 'application/json', origin: address }
  const url = address + '/api/bugs/9/apply'
  const target = await (await fetch(url, { headers })).json()
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(target) })
  assert.equal(response.status, 200)
  const { application } = await response.json()
  assert.deepEqual([application.status, application.targetUntouched, application.files, application.analysisStatus],
    ['conflict', true, ['app.js'], 'pending'])
  assert.equal(await git('rev-parse', 'HEAD'), target.head)
  assert.equal(await git('status', '--porcelain'), '?? notes.txt')
  assert.equal(await readFile(path.join(repo, 'notes.txt'), 'utf8'), 'keep these notes')
  resumeAnalysis()
  const readState = async () => (await (await fetch(address + '/api/state', { headers })).json()).bugs[0].application
  let final
  for (let attempt = 0; attempt < 60; attempt += 1) {
    final = await readState()
    if (final.analysisStatus !== 'pending') break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(final.analysis, '双方改了同一行')
  assert.equal(final.analysisStatus, 'ready')
})
