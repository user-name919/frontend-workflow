import { realpath } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { updateConfig } from './config.mjs'
import { FINAL_STATUSES, updateLedger } from './ledger.mjs'

const gitCommand = promisify(execFile)
export const git = async (cwd, ...args) => (await gitCommand('git', args, { cwd })).stdout.trim()

export class ActionError extends Error {
  constructor(message, status = 409) {
    super(message)
    this.status = status
  }
}

export async function setPaused(home, paused) {
  return updateLedger(home, ledger => { ledger.paused = paused })
}

export async function changeBug(home, id, action, hint) {
  if (hint !== undefined && (typeof hint !== 'string' || hint.length > 4000)) {
    throw new ActionError('补充信息最多 4000 字', 400)
  }
  return updateLedger(home, ledger => {
    const entry = Object.hasOwn(ledger.bugs, id) && ledger.bugs[id]
    if (!entry) throw new ActionError('找不到这个 Bug', 404)
    // 通知也会启动 Agent 并读取上轮结果，等它完成后再改变该 Bug 的状态。
    if (entry.status === 'IN_PROGRESS' || ledger.activity?.bugId === entry.id) {
      throw new ActionError('该 Bug 正在处理，请等本轮结束')
    }
    if (action === 'ignore' && entry.status !== 'IGNORED') {
      entry.statusBeforeIgnore = entry.status
      entry.status = 'IGNORED'
    } else if (action === 'unignore' && entry.status === 'IGNORED') {
      entry.status = entry.statusBeforeIgnore || 'QUEUED'
      delete entry.statusBeforeIgnore
    } else if (action === 'retry' && FINAL_STATUSES.includes(entry.status)) {
      entry.status = 'QUEUED'
      entry.crashes = 0
      // 提示和入队在同一次台账更新里提交，Agent 不会先领到没有提示的重试。
      if (hint?.trim()) entry.retryHint = hint.trim()
    } else {
      throw new ActionError('当前状态无法执行该操作，请刷新后重试')
    }
    return entry
  })
}

export async function registerRepo(home, { product, repoPath, base, name, modules }) {
  if (!/^\d+$/.test(product || '')) throw new ActionError('请输入数字产品编号', 400)
  const root = await git(path.resolve(repoPath || '.'), 'rev-parse', '--show-toplevel').then(realpath)
    .catch(() => { throw new ActionError('该路径不是可访问的 Git 仓库', 400) })
  const baseBranch = base || await git(root, 'branch', '--show-current')
  if (!baseBranch || !await git(root, 'show-ref', '--verify', '--hash', `refs/heads/${baseBranch}`).catch(() => false)) {
    throw new ActionError('请选择已有的本地基准分支', 400)
  }
  const repoName = name || path.basename(root)
  if (!repoName || repoName === '.' || repoName === '..' || /[\\/:*?"<>|]/.test(repoName)) {
    throw new ActionError('仓库名称不能包含路径分隔符或文件名保留字符', 400)
  }
  const repo = { name: repoName, path: root, baseBranch, modules: modules || '' }
  await updateConfig(home, user => {
    user.products ||= {}
    // 专用 worktree 按名称寻址。同名映射只能指向同一仓库和同一个基准分支。
    const conflict = Object.entries(user.products).some(([id, repos]) => id !== String(product) &&
      repos.some(other => other.name === repo.name && (other.path !== repo.path || other.baseBranch !== repo.baseBranch)))
    const repos = (user.products[product] ||= [])
    const index = repos.findIndex(other => other.name === repo.name)
    if (conflict || (index >= 0 && (repos[index].path !== repo.path || repos[index].baseBranch !== repo.baseBranch))) {
      throw new ActionError('该名称已用于其他仓库或基准分支，请填写不同的名称')
    }
    if (index >= 0) repos[index] = repo
    else repos.push(repo)
  })
  return repo
}
