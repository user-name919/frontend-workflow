import { createServer } from 'node:http'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { bugDir, loadConfig, paths, readJson, resolveHome, writeJson } from './config.mjs'
import { ActionError, changeBug, registerRepo, setPaused } from './control.mjs'
import { analyzeConflict, applyFix, fixDiff, previewFix } from './apply-fix.mjs'
import { chooseFolder } from './folder-picker.mjs'
import { loadLedger } from './ledger.mjs'
import { lockHolder, withLock } from './lock.mjs'
import { drainQueue, tick } from './poll.mjs'
import { listRuns, readRun, readRunLog } from './runs.mjs'
import { installRuntime, schedulerRunning } from './scheduler.mjs'

const HOST = '127.0.0.1'
const DASHBOARD_PROTOCOL = 5
const sessionFile = home => path.join(home, 'dashboard.json')
const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8']
}

async function body(req) {
  if (req.headers['content-type'] !== 'application/json') throw new ActionError('请求需要 JSON 数据', 415)
  let length = 0
  const chunks = []
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > 16_384) throw new ActionError('请求内容太长', 413)
    chunks.push(chunk)
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString())
    if (!data || Array.isArray(data) || typeof data !== 'object') throw new Error()
    return data
  } catch {
    throw new ActionError('请求格式错误', 400)
  }
}

async function snapshot(home, scheduler) {
  const locations = paths(home)
  const [ledger, config, registered, worker, querying] = await Promise.all([
    loadLedger(home), loadConfig(home), scheduler(), lockHolder(locations.lock), lockHolder(locations.queryLock)
  ])
  return {
    configured: Boolean(config.workCode),
    registered,
    paused: Boolean(ledger.paused),
    querying: Boolean(querying),
    activity: worker ? ledger.activity || null : null,
    interval: config.pollIntervalMinutes,
    poll: ledger.poll || null,
    products: config.products,
    bugs: Object.values(ledger.bugs).map(entry => {
      const { id, title, productId, status, rounds, repo, commit, evidenceLevel, summary, lastError, notified, finishedAt, applications } = entry
      return { id, title, productId, status, rounds, repo, commit, evidenceLevel, summary, lastError, notified, finishedAt, application: applications?.at(-1) }
    })
  }
}

export async function startDashboardServer(home, { scheduler = schedulerRunning, poll = tick, analyze, pickFolder = chooseFolder } = {}) {
  const token = randomBytes(32).toString('hex')
  let address
  let pickerOpen = false
  const log = line => console.log(`${new Date().toISOString()} ${line}`)
  function requestPoll(forceQuery) {
    // 查询锁合并同一时间的请求。Agent 在运行时，查询仍可以继续拉单和入队。
    return poll(home, { forceQuery, log }).catch(error => log(error.message))
  }
  function requestDrain() {
    // 本地重试已有 bug.json，平台暂不可用时也可以领取。
    return drainQueue(home, { log }).catch(error => log(error.message))
  }

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    const send = (status, value) => res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(value))
    try {
      if (req.headers.host !== new URL(address).host) return send(403, { error: '仅接受本机面板访问' })
      const url = new URL(req.url, address)
      if (req.method === 'GET' && Object.hasOwn(assets, url.pathname)) {
        const [name, type] = assets[url.pathname]
        const content = await readFile(new URL(`./dashboard/${name}`, import.meta.url))
        return res.writeHead(200, { 'Content-Type': type }).end(content)
      }
      // 访问凭证来自网址片段，浏览器不会把它发送到其他站点或静态资源请求中。
      if (req.headers['x-dashboard-token'] !== token || (req.method === 'POST' && req.headers.origin !== address)) {
        return send(403, { error: '会话已失效，请重新运行 bugfix showWeb' })
      }
      if (req.method === 'GET' && url.pathname === '/api/health') return send(200, { ok: true, protocol: DASHBOARD_PROTOCOL })
      if (req.method === 'GET' && url.pathname === '/api/state') return send(200, await snapshot(home, scheduler))
      const history = /^\/api\/bugs\/(\d+)\/runs(?:\/([a-z0-9-]{1,40})(\/log)?)?$/.exec(url.pathname)
      if (req.method === 'GET' && history) {
        const [, id, runId, logRoute] = history
        const ledger = await loadLedger(home)
        if (!Object.hasOwn(ledger.bugs, id)) throw new ActionError('找不到这个 Bug', 404)
        if (!runId) {
          const active = String(ledger.activity?.bugId) === id && await lockHolder(paths(home).lock)
          return send(200, { runs: await listRuns(home, id, active ? ledger.activity.runId : null) })
        }
        if (logRoute) {
          const rawAttempt = url.searchParams.get('attempt') || ''
          const rawCursor = url.searchParams.get('cursor')
          const attempt = Number(rawAttempt)
          const cursor = rawCursor === null ? null : Number(rawCursor)
          if (!/^[1-9]\d*$/.test(rawAttempt) || !Number.isSafeInteger(attempt) ||
              (rawCursor !== null && (!/^\d+$/.test(rawCursor) || !Number.isSafeInteger(cursor)))) {
            throw new ActionError('日志尝试编号或读取位置无效', 400)
          }
          const log = await readRunLog(home, id, runId, attempt, cursor)
          if (!log) throw new ActionError('找不到这次执行', 404)
          return send(200, log)
        }
        const run = await readRun(home, id, runId, url.searchParams.get('report') === '1')
        if (!run) throw new ActionError('找不到这次执行', 404)
        return send(200, run)
      }
      const match = /^\/api\/bugs\/(\d+)(?:\/(retry|ignore|unignore|apply|diff))?$/.exec(url.pathname)
      if (match?.[2] === 'diff' && req.method === 'GET') return send(200, { diff: await fixDiff(home, match[1]) })
      if (match?.[2] === 'apply' && req.method === 'GET') return send(200, await previewFix(home, match[1]))
      if (match?.[2] === 'apply' && req.method === 'POST') {
        const { application, conflict } = await applyFix(home, match[1], await body(req))
        const messages = { conflict: '检测到冲突，正在分析', applied: '已应用修复提交', failed: '应用失败' }
        if (conflict) analyzeConflict(home, match[1], application, conflict, analyze).catch(error => log(error.message))
        return send(200, { application, message: messages[application.status] })
      }
      if (req.method === 'GET' && match && !match[2]) {
        if (!Object.hasOwn((await loadLedger(home)).bugs, match[1])) throw new ActionError('找不到这个 Bug', 404)
        const report = await readFile(path.join(bugDir(home, match[1]), 'report.md'), 'utf8').catch(error => {
          if (error.code === 'ENOENT') return ''
          throw error
        })
        return send(200, { report: report.slice(0, 50_000) })
      }
      if (req.method === 'POST' && url.pathname === '/api/poll') {
        requestPoll(true)
        return send(202, { message: '已请求查单' })
      }
      if (req.method === 'POST' && url.pathname === '/api/pause') {
        const { paused } = await body(req)
        if (typeof paused !== 'boolean') throw new ActionError('请指定暂停或恢复', 400)
        await setPaused(home, paused)
        if (!paused) {
          requestPoll(false)
          requestDrain()
        }
        return send(200, { message: paused ? '已请求暂停' : '已恢复，正在查单' })
      }
      if (req.method === 'POST' && ['retry', 'ignore', 'unignore'].includes(match?.[2])) {
        const { hint } = await body(req)
        await changeBug(home, match[1], match[2], hint)
        if (match[2] === 'retry' || match[2] === 'unignore') requestDrain()
        return send(200, { message: { retry: '已加入重试队列', ignore: '已忽略', unignore: '已撤销忽略' }[match[2]] })
      }
      if (req.method === 'POST' && url.pathname === '/api/repositories/pick-folder') {
        await body(req)
        if (pickerOpen) throw new ActionError('已有文件夹对话框，请先完成选择')
        pickerOpen = true
        try {
          return send(200, { repoPath: await pickFolder() })
        } finally {
          pickerOpen = false
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/repositories') {
        const form = await body(req)
        if (typeof form.repoPath !== 'string' || !path.isAbsolute(form.repoPath) ||
          ['product', 'base', 'name', 'modules'].some(key => form[key] !== undefined && typeof form[key] !== 'string')) {
          throw new ActionError('请填写仓库的绝对路径及有效的仓库信息', 400)
        }
        const repo = await registerRepo(home, form)
        return send(200, { repo, message: `已登记 ${repo.name} · ${repo.baseBranch}` })
      }
      return send(404, { error: '没有这个操作' })
    } catch (error) {
      if (!(error instanceof ActionError)) console.error(error)
      return send(error instanceof ActionError ? error.status : 500, {
        error: error instanceof ActionError ? error.message : '本机服务出错，请查看 dashboard.log'
      })
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, HOST, resolve)
  })
  address = `http://${HOST}:${server.address().port}`
  return { address, token, server }
}

function openBrowser(url) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32.exe' : 'xdg-open'
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url]
  const child = spawn(command, args, { detached: true, stdio: 'ignore' })
  child.on('error', () => { /* 地址已输出，用户可以手动打开。 */ })
  child.unref()
}

async function liveSession(home) {
  const session = await readJson(sessionFile(home), null).catch(() => null)
  if (!session || !/^http:\/\/127\.0\.0\.1:\d+$/.test(session.address || '')) return null
  try {
    const response = await fetch(`${session.address}/api/health`, {
      headers: { 'x-dashboard-token': session.token }, signal: AbortSignal.timeout(500)
    })
    return response.ok ? { ...session, protocol: (await response.json()).protocol } : null
  } catch {
    return null
  }
}

export async function showWeb(home, { open = true, runtimeInstalled = false } = {}) {
  const session = await withLock(`${sessionFile(home)}.lock`, async () => {
    let current = await liveSession(home)
    const locations = paths(home)
    if (current && current.protocol !== DASHBOARD_PROTOCOL) {
      // 静态资源会重新加载，旧进程的接口仍留在内存里。空闲时一起更新服务。
      const owners = await Promise.all([lockHolder(locations.lock), lockHolder(locations.queryLock)])
      if (owners.includes(current.pid)) throw new Error('旧版面板正在处理 Bug，请等本轮结束后重新运行 bugfix showWeb')
    }
    // 复用服务时也更新静态页面，让重新打开面板能看到本次安装的界面。
    if (!runtimeInstalled) await installRuntime(home)
    if (current?.protocol === DASHBOARD_PROTOCOL) return current
    if (Number.isSafeInteger(current?.pid) && current.pid > 0) {
      try { process.kill(current.pid) } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
    await mkdir(locations.logs, { recursive: true })
    await rm(sessionFile(home), { force: true })
    const child = spawn(process.execPath, [path.join(locations.runtime, 'dashboard.mjs')], {
      detached: true, stdio: ['ignore', 'ignore', 'ignore'],
      env: { ...process.env, FRONTEND_WORK_FLOW_HOME: home }
    })
    let failure
    child.once('error', error => { failure = error })
    child.once('exit', code => { failure = new Error(`面板进程提前退出（${code}）`) })
    child.unref()
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (failure) throw failure
      current = await liveSession(home)
      if (current?.protocol === DASHBOARD_PROTOCOL) return current
      await delay(100)
    }
    child.kill()
    throw new Error('面板启动超时，请查看 dashboard.log')
  }, 400)
  const url = `${session.address}/#${session.token}`
  if (open) openBrowser(url)
  return url
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const home = resolveHome()
  try {
    await mkdir(paths(home).logs, { recursive: true })
    const log = createWriteStream(path.join(paths(home).logs, 'dashboard.log'), { flags: 'a' })
    const write = (...args) => log.write(`${args.join(' ')}\n`)
    console.log = console.error = write
    const { address, token } = await startDashboardServer(home)
    await writeJson(sessionFile(home), { address, token, pid: process.pid }, { mode: 0o600 })
  } catch (error) {
    console.error(error)
    process.exit(1)
  }
}
