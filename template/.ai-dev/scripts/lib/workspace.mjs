import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)
export async function gitText(cwd, ...args) {
  const { stdout } = await execute('git', args, { cwd, maxBuffer: 32 * 1024 * 1024 })
  return stdout.replace(/\n$/, '')
}

export async function workflowRoot(start) {
  let root = await realpath(await gitText(start, 'rev-parse', '--show-toplevel'))
  while (!await stat(path.join(root, '.ai-dev/templates')).then(s => s.isDirectory(), () => false)) {
    const parent = await gitText(root, 'rev-parse', '--show-superproject-working-tree')
    if (!parent) break
    root = await realpath(parent)
  }
  return root
}

export const contains = (dir, file) => dir === '.' || file === dir || file.startsWith(dir + '/')
export function ownerOf(entries, file) {
  return entries.filter(item => contains(item.path, file)).sort((a, b) => (b.path === '.' ? 0 : b.path.length) - (a.path === '.' ? 0 : a.path.length))[0]
}

export function validPath(file) {
  return typeof file === 'string' && file.length > 0 && !path.isAbsolute(file) &&
    !file.includes('\\') && !file.includes('\0') && (file === '.' ||
    !file.split('/').some(segment => ['', '.', '..', '.git', '.ai-dev'].includes(segment)))
}

function validateEntries(entries, label) {
  if (!Array.isArray(entries) || !entries.length) throw new Error('Expected nonempty ' + label)
  const ids = new Set()
  const paths = new Set()
  for (const item of entries) {
    if (typeof item?.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(item.id) ||
        !validPath(item.path) || ids.has(item.id.toLowerCase()) || paths.has(item.path)) {
      throw new Error('Invalid or duplicate ' + label + ' entry: ' + JSON.stringify(item))
    }
    ids.add(item.id.toLowerCase())
    paths.add(item.path)
  }
}

export async function workspaceConfig(root) {
  const bytes = await readFile(path.join(root, '.ai-dev/workspace.json')).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (!bytes) return { configDigest: null }
  const config = JSON.parse(bytes)
  if (config.schemaVersion !== 1) throw new Error('Unsupported workspace.json schemaVersion')
  validateEntries(config.repositories, 'repositories')
  validateEntries(config.projects, 'projects')
  return { config, configDigest: createHash('sha256').update(bytes).digest('hex') }
}

// Git 的 160000 条目是父仓库记录的子仓库提交。空目录里执行 Git 可能退回到父仓库。
export async function gitlinks(cwd) {
  const entries = await gitText(cwd, 'ls-files', '--stage', '-z')
  return entries.split('\0').filter(line => line.startsWith('160000 ')).map(line => {
    const tab = line.indexOf('\t')
    const [, commit, stage] = line.slice(0, tab).split(' ')
    const file = line.slice(tab + 1)
    if (stage !== '0' || !validPath(file)) throw new Error('Invalid or conflicted submodule: ' + file)
    return { file, commit }
  })
}

export async function repositoryRoot(root, repo) {
  const dir = path.resolve(root, repo.path)
  if (!validPath(repo.path) || await realpath(dir).catch(() => null) !== dir ||
      await gitText(dir, 'rev-parse', '--show-toplevel').then(p => realpath(p), () => null) !== dir) {
    throw new Error('Expected initialized Git repository at ' + repo.path + '. Check git submodule status.')
  }
  return dir
}

export function parseChanges(output) {
  const entries = output.split('\0').filter(Boolean)
  const changes = []
  for (let index = 0; index < entries.length; index++) {
    const line = entries[index]
    const status = line.slice(0, 2).trim()
    changes.push({ status, path: line.slice(3) })
    if (/[RC]/.test(status)) {
      const previous = entries[++index]
      if (status.includes('R') && previous) changes.push({ status: 'D', path: previous })
    }
  }
  return changes
}

export async function inspectWorkspace(root) {
  const { config, configDigest } = await workspaceConfig(root)
  const repositories = []
  async function visit(relative, parent, pin) {
    const spec = config?.repositories.find(repo => repo.path === relative)
    if (config && !spec) throw new Error('Missing repository in workspace.json: ' + relative)
    const id = spec?.id ?? (parent ? 'sub-' + createHash('sha256').update(relative).digest('hex').slice(0, 10) : 'root')
    const dir = await repositoryRoot(root, { path: relative })
    const [branch, baseCommit, status, links] = await Promise.all([
      gitText(dir, 'branch', '--show-current'),
      gitText(dir, 'rev-parse', 'HEAD'),
      gitText(dir, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'),
      gitlinks(dir),
    ])
    const repo = { id, path: relative, branch: branch || null, baseCommit,
      initialChanges: parseChanges(status).filter(change => !links.some(link => link.file === change.path)) }
    if (parent) {
      const entry = await gitText(path.join(root, parent.path), '--literal-pathspecs', 'ls-tree', '-z', parent.baseCommit, '--', pin.file)
      Object.assign(repo, { parentId: parent.id, parentCommit: entry.match(/^160000 commit ([0-9a-f]+)\t/)?.[1] || null,
        indexCommit: pin.commit })
    }
    repositories.push(repo)
    for (const link of links) await visit(path.posix.join(relative, link.file), repo, link)
  }
  await visit('.')
  if (config && config.repositories.length !== repositories.length) throw new Error('workspace.json repositories differ from Git')
  const projects = config?.projects ?? repositories.map(({ id, path }) => ({ id, path, repositoryId: id }))
  for (const project of projects) {
    const dir = path.resolve(root, project.path)
    if (ownerOf(repositories, project.path)?.id !== project.repositoryId ||
        await realpath(dir).catch(() => null) !== dir || !(await stat(dir)).isDirectory() ||
        !Array.isArray(project.dependencies ?? []) ||
        (project.dependencies ?? []).some(id => id === project.id || !projects.some(other => other.id === id))) {
      throw new Error('Invalid project root, repository or dependency: ' + project.id)
    }
  }
  return { schemaVersion: 1, configDigest, repositories, projects }
}

export async function currentRepositories(status) {
  const root = status.project.root
  if (!status.workspace) return [{ ...status.project, id: 'root', path: '.', dir: root }]
  const { repositories, configDigest } = status.workspace
  validateEntries(repositories, 'repositories')
  if (configDigest !== (await workspaceConfig(root)).configDigest) {
    throw new Error('workspace.json changed after initialization. Recheck project scope and start a new baseline.')
  }
  const result = []
  for (const repo of repositories) {
    const dir = await repositoryRoot(root, repo)
    const links = await gitlinks(dir)
    const children = repositories.filter(child => child.parentId === repo.id)
    if (links.length !== children.length || links.some(link => !children.some(child => child.path === path.posix.join(repo.path, link.file)))) {
      throw new Error('Submodule layout changed: ' + repo.path)
    }
    const parent = result.find(entry => entry.id === repo.parentId)
    const pin = parent?.links.find(link => path.posix.join(parent.path, link.file) === repo.path)
    result.push({ ...repo, dir, links, currentPin: pin?.commit })
  }
  return result
}

export function repositoryArtifacts(status) {
  return (status.workspace?.repositories || []).flatMap(repo =>
    ['changed-files.json', 'changes.patch'].map(file => ({
      repositoryId: repo.id, path: 'artifacts/coding-changes/repositories/' + repo.id + '/' + file,
    })))
}
