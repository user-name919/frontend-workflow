import assert from 'node:assert/strict'
import { execFile as execFileCallback } from 'node:child_process'
import { cp, mkdtemp, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { mutateFeature, readFeature } from '../template/.ai-dev/scripts/lib/workspace-store.mjs'
import { contextWikiCommand } from '../template/.ai-dev/scripts/context-wiki.mjs'
import { evaluateGate } from '../template/.ai-dev/scripts/lib/gates.mjs'
import { fillContextWiki } from './helpers/context-wiki.mjs'

const execFile = promisify(execFileCallback)
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const initScript = path.join(repositoryRoot, 'template/.ai-dev/scripts/init-change.mjs')
const validateScript = path.join(repositoryRoot, 'template/.ai-dev/scripts/validate-change.mjs')

async function git(cwd, ...args) {
  return execFile('git', args, { cwd })
}

async function makeProject() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'frontend-work-flow-init-')))
  await cp(path.join(repositoryRoot, 'template/.ai-dev'), path.join(root, '.ai-dev'), { recursive: true })
  await mkdir(path.join(root, 'src'))
  await writeFile(path.join(root, 'src/index.js'), 'export const value = 1\n')
  await git(root, 'init', '-b', 'main')
  await git(root, 'config', 'user.name', 'Test User')
  await git(root, 'config', 'user.email', 'test@example.com')
  await git(root, 'add', '.')
  await git(root, 'commit', '-m', 'initial')
  await writeFile(path.join(root, 'local.env'), 'LOCAL_ONLY=true\n')
  return root
}

async function isDirectory(target) {
  return (await stat(target)).isDirectory()
}

test('creates a layered feature workspace from an explicit business requirement id', async () => {
  const projectRoot = await makeProject()
  const baseCommit = (await git(projectRoot, 'rev-parse', 'HEAD')).stdout.trim()

  const result = await execFile('node', [
    initScript,
    '--title', '错题本教研学校字段调整',
    '--id', 'R-KF-649215',
    '--id-source', 'document'
  ], { cwd: projectRoot })

  const featureDir = path.join(projectRoot, '.ai-dev/features/R-KF-649215')
  assert.equal(result.stdout.trim(), '.ai-dev/features/R-KF-649215')
  const status = JSON.parse(await readFile(path.join(featureDir, 'status.json'), 'utf8'))
  assert.equal(status.id, 'R-KF-649215')
  assert.equal(status.title, '错题本教研学校字段调整')
  assert.equal(status.idSource, 'document')
  assert.deepEqual(status.externalIds, [])
  assert.equal(status.project.root, projectRoot)
  assert.equal(status.project.branch, 'main')
  assert.equal(status.project.baseCommit, baseCommit)
  assert.deepEqual(status.project.initialChanges, [{ status: '??', path: 'local.env' }])
  assert.equal(status.schemaVersion, 2)
  assert.equal(status.control.version, 0)
  assert.equal(status.policy.mode, 'strict')
  assert.equal(status.contextWiki.path, '.rag-context/错题本教研学校字段调整.md')
  const wiki = await readFile(path.join(projectRoot, status.contextWiki.path), 'utf8')
  assert.match(wiki, /requirement-context:draft/)
  assert.match(wiki, /R-KF-649215/)
  assert.match(wiki, /## 6\. 信息依据/)
  await assert.rejects(contextWikiCommand(featureDir, 'check'), { code: 'CONTEXT_WIKI_DRAFT' })
  assert.ok((await evaluateGate(featureDir, 'final')).errors.some((error) => error.code === 'CONTEXT_WIKI_DRAFT'))
  await writeFile(path.join(projectRoot, status.contextWiki.path), wiki.replace('<!-- requirement-context:draft -->', ''))
  await assert.rejects(contextWikiCommand(featureDir, 'check'), { code: 'CONTEXT_WIKI_INCOMPLETE' })
  await fillContextWiki(featureDir)
  assert.equal((await contextWikiCommand(featureDir, 'check')).wiki.path, status.contextWiki.path)

  for (const relative of [
    'artifacts/analysis',
    'artifacts/design',
    'artifacts/coding-changes/coding',
    'artifacts/verification',
    'revisions'
  ]) {
    assert.equal(await isDirectory(path.join(featureDir, relative)), true)
  }
  assert.equal(
    JSON.parse(await readFile(path.join(featureDir, 'artifacts/coding-changes/changed-files.json'), 'utf8')).files.length,
    0
  )
  assert.equal(await readFile(path.join(featureDir, 'artifacts/coding-changes/changes.patch'), 'utf8'), '')

  const validation = await execFile('node', [validateScript, featureDir], { cwd: projectRoot })
  assert.equal(validation.stdout.trim(), 'Valid feature: .ai-dev/features/R-KF-649215 (INGEST)')
})

test('an active legacy feature can bind its existing Wiki without overwriting it', async () => {
  const projectRoot = await makeProject()
  await execFile('node', [initScript, '--title', '旧需求', '--id', 'REQ-LEGACY'], { cwd: projectRoot })
  const featureDir = path.join(projectRoot, '.ai-dev/features/REQ-LEGACY')
  const { wikiPath, text } = await fillContextWiki(featureDir)
  const status = await readFeature(featureDir)
  await mutateFeature(featureDir, { expectedVersion: status.control.version, event: { type: 'test.legacy', actor: 'test' } }, (draft) => { delete draft.contextWiki })
  const result = await contextWikiCommand(featureDir, 'ensure')
  assert.equal(result.wiki.path, '.rag-context/旧需求.md')
  assert.equal(await readFile(wikiPath, 'utf8'), text)
})

test('different features with the same title do not overwrite the first Wiki', async () => {
  const projectRoot = await makeProject()
  await execFile('node', [initScript, '--title', '同名需求', '--id', 'REQ-ONE'], { cwd: projectRoot })
  const first = await readFeature(path.join(projectRoot, '.ai-dev/features/REQ-ONE'))
  const firstWiki = await readFile(path.join(projectRoot, first.contextWiki.path), 'utf8')
  await execFile('node', [initScript, '--title', '同名需求', '--id', 'REQ-TWO'], { cwd: projectRoot })
  const second = await readFeature(path.join(projectRoot, '.ai-dev/features/REQ-TWO'))
  assert.equal(first.contextWiki.path, '.rag-context/同名需求.md')
  assert.equal(second.contextWiki.path, '.rag-context/同名需求-REQ-TWO.md')
  assert.equal(await readFile(path.join(projectRoot, first.contextWiki.path), 'utf8'), firstWiki)
})

test('a bugfix links to a completed feature and reuses its Wiki without changing history', async () => {
  const projectRoot = await makeProject()
  await execFile('node', [initScript, '--title', '学员曲线', '--id', 'REQ-OLD'], { cwd: projectRoot })
  const parentDir = path.join(projectRoot, '.ai-dev/features/REQ-OLD')
  let parent = await readFeature(parentDir)
  parent = await mutateFeature(parentDir, {
    expectedVersion: parent.control.version,
    event: { type: 'test.complete', actor: 'test' },
  }, (draft) => { draft.state = 'COMPLETE' })
  const before = await readFile(path.join(parentDir, 'status.json'), 'utf8')
  const wikiPath = path.join(projectRoot, parent.contextWiki.path)
  const wikiBefore = await readFile(wikiPath, 'utf8')

  await execFile('node', [initScript, '--title', '修复曲线空数据', '--id', 'REQ-FIX', '--follow-up', 'REQ-OLD'], { cwd: projectRoot })
  const followUp = await readFeature(path.join(projectRoot, '.ai-dev/features/REQ-FIX'))
  assert.equal(followUp.state, 'INGEST')
  assert.equal(followUp.followUpOf.featureId, 'REQ-OLD')
  assert.deepEqual(followUp.contextWiki, parent.contextWiki)
  assert.ok(followUp.project.initialChanges.some((change) => change.path === parent.contextWiki.path))
  assert.equal(await readFile(wikiPath, 'utf8'), wikiBefore)
  assert.equal(await readFile(path.join(parentDir, 'status.json'), 'utf8'), before)
  assert.equal(followUp.approvals.final, null)
})

test('follow-up rejects an active or unsafe parent', async () => {
  const projectRoot = await makeProject()
  await execFile('node', [initScript, '--title', '进行中', '--id', 'REQ-OPEN'], { cwd: projectRoot })
  await assert.rejects(execFile('node', [initScript, '--title', '修复', '--id', 'REQ-FIX', '--follow-up', 'REQ-OPEN'], { cwd: projectRoot }), /must be completed/)
  await assert.rejects(execFile('node', [initScript, '--title', '修复', '--id', 'REQ-FIX', '--follow-up', '../REQ-OPEN'], { cwd: projectRoot }), /Requirement id/)
})

test('a completed legacy feature without a binding reuses the Wiki that identifies it', async () => {
  const projectRoot = await makeProject()
  await execFile('node', [initScript, '--title', '旧曲线', '--id', 'REQ-OLD'], { cwd: projectRoot })
  const parentDir = path.join(projectRoot, '.ai-dev/features/REQ-OLD')
  const { wikiPath, text } = await fillContextWiki(parentDir)
  const status = await readFeature(parentDir)
  await mutateFeature(parentDir, { expectedVersion: status.control.version, event: { type: 'test.legacy', actor: 'test' } }, (draft) => {
    draft.state = 'COMPLETE'
    delete draft.contextWiki
  })
  await execFile('node', [initScript, '--title', '修复旧曲线', '--id', 'REQ-FIX', '--follow-up', 'REQ-OLD'], { cwd: projectRoot })
  const followUp = await readFeature(path.join(projectRoot, '.ai-dev/features/REQ-FIX'))
  assert.equal(followUp.contextWiki.path, '.rag-context/旧曲线.md')
  assert.equal(await readFile(wikiPath, 'utf8'), text)
})

test('an ambiguous legacy Wiki requires an explicitly selected existing path', async () => {
  const projectRoot = await makeProject()
  await execFile('node', [initScript, '--title', '旧曲线', '--id', 'REQ-OLD'], { cwd: projectRoot })
  const parentDir = path.join(projectRoot, '.ai-dev/features/REQ-OLD')
  const parent = await readFeature(parentDir)
  const wikiPath = path.join(projectRoot, parent.contextWiki.path)
  await writeFile(wikiPath, '人工维护的旧 Wiki，尚无需求编号。\n')
  await mutateFeature(parentDir, { expectedVersion: parent.control.version, event: { type: 'test.legacy', actor: 'test' } }, (draft) => {
    draft.state = 'COMPLETE'
    delete draft.contextWiki
  })
  const args = [initScript, '--title', '修复', '--id', 'REQ-FIX', '--follow-up', 'REQ-OLD']
  await assert.rejects(execFile('node', args, { cwd: projectRoot }), /Cannot uniquely associate/)
  await assert.rejects(execFile('node', [...args, '--wiki', '../outside.md'], { cwd: projectRoot }), /directly inside/)
  await execFile('node', [...args, '--wiki', parent.contextWiki.path], { cwd: projectRoot })
  const followUp = await readFeature(path.join(projectRoot, '.ai-dev/features/REQ-FIX'))
  assert.equal(followUp.contextWiki.path, parent.contextWiki.path)
  assert.equal(await readFile(wikiPath, 'utf8'), '人工维护的旧 Wiki，尚无需求编号。\n')
})

test('generates a stable local id when only a requirement title is available', async () => {
  const projectRoot = await makeProject()

  const result = await execFile('node', [
    initScript,
    '--title', '只有名称的需求'
  ], { cwd: projectRoot })

  const relativeDir = result.stdout.trim()
  const date = new Date()
  const datePart = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((value, index) => index === 0 ? String(value) : String(value).padStart(2, '0'))
    .join('')
  assert.match(relativeDir, new RegExp(`^\\.ai-dev/features/REQ-${datePart}-[A-F0-9]{6}$`))

  const status = JSON.parse(await readFile(path.join(projectRoot, relativeDir, 'status.json'), 'utf8'))
  assert.equal(status.title, '只有名称的需求')
  assert.equal(status.idSource, 'generated')
  assert.deepEqual(status.externalIds, [])
})
