#!/usr/bin/env node

/**
 * 解决什么问题：实现完成后需要可审查的改动清单、指向真实文件的链接和可保存的 patch。不能自动 commit / merge / push。路径若逃出项目或走进 .ai-dev，会把工作流账本和业务代码搅在一起。
 * 通过什么方式解决：对照 status.project.baseCommit 分类 added/modified/deleted，在 coding/ 建软链，写 changed-files.json 与 changes.patch。未声明的脏路径只进 undeclaredChanges 警告，不静默丢弃。mutateFeature 只记 coding.record 事件。
 * 触发时机：某个已批准任务改完业务代码、准备进入任务结果或验证之前。
 * 被谁控制触发：主 Agent 按规则跑本脚本并列出文件；人也可补跑。本脚本从不 git commit。
 */

import { execFile as execFileCallback } from 'node:child_process'
import { access, lstat, mkdir, readFile, readlink, realpath, symlink, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { computeProjectDigest } from './lib/snapshots.mjs'
import { createHash } from 'node:crypto'
import { currentRepositories, gitText, ownerOf, parseChanges, validPath } from './lib/workspace.mjs'
import { traceCli } from './lib/monitor-events.mjs'
import { mutateFeature, readFeature, StoreError } from './lib/workspace-store.mjs'

const execFile = promisify(execFileCallback)

async function exists(target) {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

function projectPath(projectRoot, rawPath) {
  if (!rawPath || path.isAbsolute(rawPath)) throw new Error(`${rawPath || 'Empty path'} must stay inside the project`)
  const normalized = path.normalize(rawPath)
  const absolute = path.resolve(projectRoot, normalized)
  const relative = path.relative(projectRoot, absolute)
  // 业务改动必须落在仓库内且不能写进 .ai-dev，避免把账本路径当实现文件。
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || relative === '.ai-dev' || relative.startsWith(`.ai-dev${path.sep}`)) {
    throw new Error(`${rawPath} must stay inside the project and outside .ai-dev`)
  }
  return { absolute, relative: relative.split(path.sep).join('/') }
}

async function existedAtBase(projectRoot, baseCommit, relative) {
  try {
    await execFile('git', ['cat-file', '-e', `${baseCommit}:${relative}`], { cwd: projectRoot })
    return true
  } catch {
    return false
  }
}

async function differsFromBase(projectRoot, baseCommit, relative) {
  try {
    await execFile('git', ['--literal-pathspecs', 'diff', '--quiet', baseCommit, '--', relative], { cwd: projectRoot })
    return false
  } catch (error) {
    // git diff --quiet：退出码 1 表示相对基线有差异，不是命令失败。
    if (error.code === 1) return true
    throw error
  }
}

async function newFilePatch(projectRoot, relative) {
  try {
    await execFile('git', ['diff', '--no-index', '--binary', '--', '/dev/null', relative], { cwd: projectRoot })
    return ''
  } catch (error) {
    // --no-index 对新文件同样用退出码 1 带回 patch 正文。
    if (error.code === 1) return error.stdout.replace(/\n$/, '')
    throw error
  }
}

async function ensureCodeLink(codingRoot, projectRoot, file) {
  const linkPath = path.join(codingRoot, file.relative)
  const linkRelative = `coding/${file.relative}`
  if (!file.currentExists) {
    try {
      const current = await lstat(linkPath)
      if (!current.isSymbolicLink()) throw new Error(`${linkRelative} exists and is not a symbolic link`)
      await unlink(linkPath)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    return null
  }

  await mkdir(path.dirname(linkPath), { recursive: true })
  const target = path.relative(path.dirname(linkPath), file.absolute)
  try {
    const current = await lstat(linkPath)
    if (!current.isSymbolicLink() || await readlink(linkPath) !== target) {
      throw new Error(`${linkRelative} already exists with a different target`)
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    await symlink(target, linkPath)
  }
  return linkRelative
}

/**
 * 把声明过的项目内文件做成清单、软链和相对 baseCommit 的 patch，并写入 coding.record。
 * 与 base 无差异的路径会被跳过；init 时已脏的路径标 preExisting，便于 final 区分历史改动。
 * 不创建 git commit。未列入参数但工作区已脏的路径只警告，避免 final 漏收。
 */
export async function recordCodeChanges(rawFeatureDir, rawPaths, options = {}) {
  if (!rawPaths?.length) throw new Error('At least one changed file path is required')
  const featureDir = await realpath(path.resolve(rawFeatureDir))
  const status = await readFeature(featureDir)
  if (status.state === 'COMPLETE') throw new StoreError('COMPLETE_IS_HISTORY', 'Record bugfix changes in a linked follow-up feature')
  const expectedVersion = Number.isInteger(options.expectedVersion)
    ? options.expectedVersion
    : status.control.version
  const projectRoot = await realpath(status.project?.root)
  const gitRoot = await realpath(await gitText(projectRoot, 'rev-parse', '--show-toplevel'))
  if (projectRoot !== gitRoot) throw new Error('status.json project root does not match the Git repository')

  const repos = await currentRepositories(status)
  const candidate = status.workspace && await computeProjectDigest(projectRoot, status.workspace)
  // Wiki 属于本次需求交付；自动纳入清单，避免调用方只列业务代码时漏掉文档。
  const uniquePaths = [...new Set([...rawPaths, ...(status.contextWiki?.path ? [status.contextWiki.path] : [])])]
    .map(rawPath => projectPath(projectRoot, rawPath))
  const files = []
  for (const file of uniquePaths) {
    if (!validPath(file.relative)) throw new Error('Invalid business path: ' + file.relative)
    const repo = ownerOf(repos, file.relative)
    const local = path.relative(repo.dir, file.absolute).split(path.sep).join('/')
    if (!local || await realpath(path.dirname(file.absolute)).catch(error => {
      if (error.code !== 'ENOENT') throw error
      return path.dirname(file.absolute)
    }) !== path.dirname(file.absolute)) throw new Error('Invalid repository path: ' + file.relative)
    const baseExists = await existedAtBase(repo.dir, repo.baseCommit, local)
    const currentExists = await exists(file.absolute)
    if (currentExists && !(await lstat(file.absolute)).isFile()) {
      throw new Error(`${file.relative} must be a file`)
    }
    const changed = baseExists
      ? (!currentExists || await differsFromBase(repo.dir, repo.baseCommit, local))
      : currentExists
    if (!changed) continue
    files.push({
      ...file,
      currentExists,
      status: !baseExists ? 'added' : currentExists ? 'modified' : 'deleted',
      repo, local,
      preExisting: repo.initialChanges?.some(change => change.path === local) || false
    })
  }
  files.sort((left, right) => left.relative.localeCompare(right.relative))

  const codingChangesDir = path.join(featureDir, 'artifacts/coding-changes')
  const codingRoot = path.join(codingChangesDir, 'coding')
  const manifestFiles = []
  for (const file of files) {
    manifestFiles.push({
      path: file.relative,
      ...(status.workspace ? { repositoryId: file.repo.id, repositoryPath: file.local } : {}),
      status: file.status,
      preExisting: file.preExisting,
      link: await ensureCodeLink(codingRoot, projectRoot, file)
    })
  }

  const declared = new Set(uniquePaths.map(file => file.relative))
  const patches = []
  const undeclaredChanges = []
  const repositories = []
  for (const repo of repos) {
    // 总清单使用工作空间路径。生成补丁时切到各自的仓库和基线，避免两个项目的同名文件混在一起。
    const owned = files.filter(file => file.repo === repo)
    const tracked = owned.filter(file => file.status !== 'added').map(file => file.local)
    const sections = []
    if (tracked.length) {
      const patch = await gitText(repo.dir, '--literal-pathspecs', 'diff', '--binary', '--no-ext-diff', repo.baseCommit, '--', ...tracked)
      if (patch) sections.push(patch)
    }
    for (const file of owned.filter(file => file.status === 'added')) {
      const patch = await newFilePatch(repo.dir, file.local)
      if (patch) sections.push(patch)
    }
    const patch = sections.length ? sections.join('\n') + '\n' : ''
    if (patch) patches.push(patch)
    const initial = new Set(repo.initialChanges?.map(change => change.path))
    const porcelain = await gitText(repo.dir, 'status', '--porcelain=v1', '-z', '--untracked-files=all',
      ...(status.workspace ? ['--ignore-submodules=all'] : []))
    const dirty = parseChanges(porcelain).map(change => change.path)
    if (status.workspace) {
      // 提交后 git status 可能已干净，还要比较初始化时的提交与当前 HEAD，才能发现未声明但已提交的文件。
      const committed = await gitText(repo.dir, 'diff', '--name-only', '--no-renames', '--ignore-submodules=all', '-z', repo.baseCommit, 'HEAD')
      dirty.push(...committed.split('\0').filter(Boolean))
    }
    for (const local of new Set(dirty)) {
      const relative = path.posix.join(repo.path, local)
      if (!local.startsWith('.ai-dev/') && !declared.has(relative) && !initial.has(local)) undeclaredChanges.push(relative)
    }
    const branch = await gitText(repo.dir, 'branch', '--show-current')
    const summary = { id: repo.id, path: repo.path, branch: branch || null, baseCommit: repo.baseCommit }
    repositories.push(summary)
    if (status.workspace) {
      const dir = path.join(codingChangesDir, 'repositories', repo.id)
      await mkdir(dir, { recursive: true })
      summary.head = await gitText(repo.dir, 'rev-parse', 'HEAD')
      if (repo.parentId) Object.assign(summary, { parentId: repo.parentId, parentCommit: repo.parentCommit,
        initialIndexCommit: repo.indexCommit, indexCommit: repo.currentPin })
      summary.patch = 'repositories/' + repo.id + '/changes.patch'
      const scoped = { ...summary, files: manifestFiles.filter(file => file.repositoryId === repo.id) }
      const content = JSON.stringify(scoped, null, 2) + '\n'
      summary.filesDigest = createHash('sha256').update(content).digest('hex')
      summary.patchDigest = createHash('sha256').update(patch).digest('hex')
      await writeFile(path.join(dir, 'changed-files.json'), content)
      await writeFile(path.join(dir, 'changes.patch'), patch)
    }
  }
  const now = options.now || new Date()
  const manifest = {
    projectRoot,
    branch: repositories[0].branch,
    ...(status.workspace ? { repositories, candidateDigest: candidate.digest } : {}),
    baseCommit: status.project.baseCommit,
    recordedAt: now.toISOString(),
    files: manifestFiles,
    undeclaredChanges,
    warnings: undeclaredChanges.length
      ? [status.workspace ? 'Reconcile all undeclared changes before final review' :
        'Undeclared dirty paths detected; include them in record-code-changes or confirm they are out of scope for final']
      : [],
  }
  await Promise.all([
    writeFile(path.join(codingChangesDir, 'changed-files.json'), `${JSON.stringify(manifest, null, 2)}\n`),
    writeFile(path.join(codingChangesDir, 'changes.patch'), patches.join(''))
  ])

  await mutateFeature(
    featureDir,
    {
      expectedVersion,
      event: {
        type: 'coding.record',
        actor: options.actor || 'system',
        data: { fileCount: manifest.files.length },
      },
    },
    () => {},
  )
  return manifest
}

const invokedPath = process.argv[1] && path.resolve(process.argv[1])
if (invokedPath === fileURLToPath(import.meta.url)) {
  traceCli('record-code-changes.mjs')
  const [, , featureDir, ...files] = process.argv
  // CLI：必须显式列出要入账的相对路径，防止把整个工作区脏文件默认收进去。
  if (!featureDir || !files.length) {
    console.error('Usage: node .ai-dev/scripts/record-code-changes.mjs <feature-dir> <file...>')
    process.exit(1)
  }
  try {
    const manifest = await recordCodeChanges(featureDir, files)
    console.log(`Recorded ${manifest.files.length} changed file(s)`)
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
