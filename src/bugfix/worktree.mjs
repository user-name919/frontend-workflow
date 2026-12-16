import { execFile as execFileCallback } from 'node:child_process'
import { access, mkdir, symlink } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { paths } from './config.mjs'

const execFile = promisify(execFileCallback)

async function exists(target) {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

async function git(cwd, ...args) {
  return (await execFile('git', args, { cwd })).stdout.trim()
}

export function worktreePath(home, repo) {
  return path.join(paths(home).worktrees, repo.name)
}

export function autofixBranch(repo) {
  return `autofix/${repo.baseBranch}`
}

// 每个仓库使用专用工作树，修复时不改动开发者正在使用的工作区。
export async function prepareWorktree(home, repo) {
  const target = worktreePath(home, repo)
  const branch = autofixBranch(repo)
  await git(repo.path, 'worktree', 'prune')

  if (!await exists(target)) {
    await mkdir(path.dirname(target), { recursive: true })
    let branchExists = true
    try {
      await git(repo.path, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`)
    } catch {
      branchExists = false
    }
    if (branchExists) await git(repo.path, 'worktree', 'add', target, branch)
    else await git(repo.path, 'worktree', 'add', '-b', branch, target, repo.baseBranch)
  } else {
    // 这里清理的是上次中断留下的专用目录，只有自动修复流程会使用它。
    await git(target, 'reset', '--hard')
    await git(target, 'clean', '-fd')
  }

  // 同步基线分支时保留原提交历史，避免已经通知给负责人的提交编号失效。
  try {
    await git(target, 'merge', '--no-edit', repo.baseBranch)
  } catch {
    await git(target, 'merge', '--abort').catch(() => {})
  }

  const modules = path.join(repo.path, 'node_modules')
  const linked = path.join(target, 'node_modules')
  if (await exists(modules) && !await exists(linked)) {
    await symlink(modules, linked, process.platform === 'win32' ? 'junction' : 'dir')
  }
  return { path: target, branch }
}

export async function commitOnWorktree(home, repo, commit) {
  if (!/^[0-9a-f]{7,40}$/i.test(commit || '')) return false
  try {
    await git(worktreePath(home, repo), 'merge-base', '--is-ancestor', commit, 'HEAD')
    return true
  } catch {
    return false
  }
}
