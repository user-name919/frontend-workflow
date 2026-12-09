import { execFile as execFileCallback, spawn } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { bugDir, CONFIG_HINT, loadConfig, resolveHome, updateConfig } from './config.mjs'
import { DEFAULT_COMMANDS, isAvailable } from './agents.mjs'
import { loadLedger } from './ledger.mjs'
import { tick } from './poll.mjs'
import { installRuntime, schedulerRunning, startScheduler, stopScheduler } from './scheduler.mjs'
import { renderWiki } from './wiki.mjs'
import { worktreePath } from './worktree.mjs'

const execFile = promisify(execFileCallback)

export const BUGFIX_HELP = `Bug 自动修复（本地轮询）

  frontend-work-flow bugfix config --work-code <工号> [--notify-to <工号>] [--interval <分钟>]
  frontend-work-flow bugfix add-repo --product <productId> [--path <仓库>] [--base <分支>] [--name <名称>] [--modules <模块说明>]
  frontend-work-flow bugfix use <codex|cursor|claude>   调整默认 Agent（下一个 bug 生效）
  frontend-work-flow bugfix start | stop | status       登记 / 取消 / 查看定时轮询
  frontend-work-flow bugfix run-once                    立即轮询并处理一轮
  frontend-work-flow bugfix list                        查看 bug 台账
  frontend-work-flow bugfix wiki                        生成并打开修复记录文档
  frontend-work-flow bugfix open <bug-id>               打开该 bug 的 worktree`

function parseFlags(args) {
  const flags = {}
  const positional = []
  for (let index = 0; index < args.length; index += 1) {
    if (args[index].startsWith('--')) flags[args[index].slice(2)] = args[++index]
    else positional.push(args[index])
  }
  return { flags, positional }
}

async function git(cwd, ...args) {
  return (await execFile('git', args, { cwd })).stdout.trim()
}

export async function runBugfixCli(args, options = {}) {
  const home = resolveHome(options.home)
  const stdout = options.stdout || console.log
  const [command = 'help', ...rest] = args
  const { flags, positional } = parseFlags(rest)

  if (command === 'config') {
    if (flags['work-code'] || flags['notify-to'] || flags.interval) {
      await updateConfig(home, user => {
        if (flags['work-code']) user.workCode = String(flags['work-code'])
        if (flags['notify-to']) user.notifyTo = String(flags['notify-to'])
        if (flags.interval) user.pollIntervalMinutes = Number(flags.interval)
      })
    }
    const config = await loadConfig(home)
    if (!config.workCode) return stdout(CONFIG_HINT)
    stdout(`查询工号：${config.workCode}\n通知目标：${config.notifyTo}\n轮询间隔：${config.pollIntervalMinutes} 分钟\nAgent 优先级：${config.agents.join(' > ')}`)
    for (const [productId, repos] of Object.entries(config.products)) {
      for (const repo of repos) stdout(`产品 ${productId} → ${repo.name} (${repo.path} @ ${repo.baseBranch})${repo.modules ? ` 模块：${repo.modules}` : ''}`)
    }
    if (!Object.keys(config.products).length) stdout('尚未配置产品与仓库的映射：在仓库内执行 bugfix add-repo --product <productId>')
    return
  }

  if (command === 'add-repo') {
    if (!flags.product) throw new Error('add-repo 需要 --product <productId>')
    const root = await realpath(await git(path.resolve(flags.path || '.'), 'rev-parse', '--show-toplevel'))
    const repo = {
      name: flags.name || path.basename(root),
      path: root,
      baseBranch: flags.base || await git(root, 'branch', '--show-current'),
      modules: flags.modules || ''
    }
    if (!repo.baseBranch) throw new Error('无法确定基准分支，请用 --base 指定')
    await updateConfig(home, user => {
      user.products ||= {}
      const repos = (user.products[flags.product] ||= [])
      const index = repos.findIndex(candidate => candidate.name === repo.name)
      if (index >= 0) repos[index] = repo
      else repos.push(repo)
    })
    return stdout(`产品 ${flags.product} → ${repo.name}，修复基于分支 ${repo.baseBranch}`)
  }

  if (command === 'use') {
    const agent = positional[0]
    const config = await loadConfig(home)
    if (!DEFAULT_COMMANDS[agent] && !config.agentCommands[agent]) throw new Error(`未知 Agent：${agent}`)
    const agents = [agent, ...config.agents.filter(candidate => candidate !== agent)]
    await updateConfig(home, user => { user.agents = agents })
    return stdout(`Agent 优先级：${agents.join(' > ')}`)
  }

  if (command === 'start') {
    const config = await loadConfig(home)
    if (!config.workCode) throw new Error(CONFIG_HINT)
    const usable = []
    for (const agent of config.agents) {
      const template = config.agentCommands[agent] || DEFAULT_COMMANDS[agent]
      if (template && await isAvailable(template[0])) usable.push(agent)
    }
    if (!usable.length) throw new Error(`未找到可用的 Agent 命令行（${config.agents.join('、')}）`)
    stdout(await startScheduler(home, config))
    return stdout(`可用 Agent：${usable.join(' > ')}`)
  }

  if (command === 'stop') return stdout(await stopScheduler())

  if (command === 'status' || command === 'list') {
    const ledger = await loadLedger(home)
    const entries = Object.values(ledger.bugs).sort((left, right) => left.id - right.id)
    if (command === 'status') stdout(`定时轮询：${await schedulerRunning() ? '运行中' : '未登记'}`)
    if (!entries.length) return stdout('台账为空。')
    for (const entry of entries) {
      const detail = [entry.repo, entry.commit?.slice(0, 8), entry.evidenceLevel ? `证据${entry.evidenceLevel}级` : null, entry.notesSaved ? '已更新验证笔记' : null, entry.notified === false ? '未通知' : null].filter(Boolean).join(' ')
      stdout(`${entry.id}  ${entry.status.padEnd(12)} ${entry.title}${detail ? `  [${detail}]` : ''}`)
    }
    return
  }

  if (command === 'run-once') {
    await installRuntime(home)
    const result = await tick(home, { log: stdout })
    return stdout(`本轮结果：${result.state}`)
  }

  if (command === 'wiki') {
    const config = await loadConfig(home)
    const index = path.join(await renderWiki(home, config), 'index.md')
    stdout(`文档：${index}`)
    if (options.launch === false) return
    for (const editor of [config.editor, 'cursor', 'code'].filter(Boolean)) {
      if (await isAvailable(editor)) {
        spawn(editor, [index], { detached: true, stdio: 'ignore', shell: process.platform === 'win32' }).unref()
        break
      }
    }
    return
  }

  if (command === 'open') {
    const id = positional[0]
    const entry = (await loadLedger(home)).bugs[String(id)]
    if (!entry) throw new Error(`台账中没有 bug ${id}`)
    const config = await loadConfig(home)
    stdout(`报告：${path.join(bugDir(home, id), 'report.md')}`)
    const repo = (config.products[String(entry.productId)] || []).find(candidate => candidate.name === entry.repo)
    if (!repo) return stdout('该 bug 没有代码改动。')
    const target = worktreePath(home, repo)
    stdout(`worktree：${target}${entry.commit ? `\n查看改动：git -C ${repo.path} show ${entry.commit}` : ''}`)
    for (const editor of [config.editor, 'cursor', 'code'].filter(Boolean)) {
      if (await isAvailable(editor)) {
        spawn(editor, [target], { detached: true, stdio: 'ignore', shell: process.platform === 'win32' }).unref()
        break
      }
    }
    return
  }

  stdout(BUGFIX_HELP)
}
