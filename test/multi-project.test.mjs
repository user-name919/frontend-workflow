import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { suggestWorkspace } from '../template/.ai-dev/scripts/inspect-workspace.mjs'
import { createFeatureWorkspace } from '../template/.ai-dev/scripts/init-change.mjs'
import { recordCodeChanges } from '../template/.ai-dev/scripts/record-code-changes.mjs'
import { captureVerificationSnapshot } from '../template/.ai-dev/scripts/lib/acceptance.mjs'
import { openQaRound } from '../template/.ai-dev/scripts/lib/qa-round.mjs'
import { createReviewPackage } from '../template/.ai-dev/scripts/lib/review-package.mjs'
import { readSnapshot, verifySnapshot } from '../template/.ai-dev/scripts/lib/snapshots.mjs'
import { prepareTask } from '../template/.ai-dev/scripts/prepare-task.mjs'
import { checkProjectScope } from '../template/.ai-dev/scripts/lib/project-scope.mjs'
import { runVerification } from '../template/.ai-dev/scripts/lib/verification.mjs'
import { acceptanceFixture } from './helpers/acceptance.mjs'
import { readFeature } from '../template/.ai-dev/scripts/lib/workspace-store.mjs'

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' }).trim()
}

async function fixture(t) {
  const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'multi-project-')))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const root = path.join(temp, 'workspace')
  const source = path.join(temp, 'source')
  const child = path.join(root, 'apps/web')
  for (const dir of [source, root]) {
    await mkdir(dir)
    git(dir, 'init', '-q', '-b', 'main')
  }
  await writeFile(path.join(source, 'item.txt'), 'base\n')
  await writeFile(path.join(source, 'remove.txt'), 'base\n')
  git(source, 'add', '.')
  git(source, 'commit', '-qm', 'initial')
  git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, 'apps/web')
  await cp('template/.ai-dev', path.join(root, '.ai-dev'), { recursive: true })
  await mkdir(path.join(root, 'apps/admin'))
  await writeFile(path.join(root, 'apps/admin/item.txt'), 'admin\n')
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'workspace')
  return { root, child }
}

const init = root => createFeatureWorkspace(root, { id: 'REQ-MULTI', title: '联合改动' })
const json = async file => JSON.parse(await readFile(file, 'utf8'))

test('child entry resolves the owner and records child branch, parent pin and initial changes', async t => {
  const { root, child } = await fixture(t)
  const pin = git(child, 'rev-parse', 'HEAD')
  await writeFile(path.join(child, 'item.txt'), 'updated')
  git(child, 'commit', '-qam', 'ahead')
  git(child, 'switch', '--detach', '-q')
  await writeFile(path.join(child, '已有改动.txt'), 'before')
  const feature = await init(child)
  const status = await readFeature(feature)
  assert.equal(status.project.root, root)
  const web = status.workspace.repositories.find(repo => repo.path === 'apps/web')
  assert.equal(web.parentCommit, pin)
  assert.equal(web.baseCommit, git(child, 'rev-parse', 'HEAD'))
  assert.equal(web.branch, null)
  assert.equal(web.initialChanges[0].path, '已有改动.txt')
  const baseline = await json(path.join(feature, 'revisions/code-baseline.json'))
  assert.ok(baseline.files.find(file => file.path === 'apps/web/已有改动.txt').sha256)
})

test('uninitialized child cannot silently use the parent Git directory', async t => {
  const { root } = await fixture(t)
  git(root, 'submodule', 'deinit', '-q', 'apps/web')
  await assert.rejects(init(root), /apps\/web/)
  await assert.rejects(readFile(path.join(root, '.ai-dev/features/REQ-MULTI/status.json')), { code: 'ENOENT' })
})

test('repository patches preserve edits, deletes and new files, and catch undeclared child edits', async t => {
  const { root, child } = await fixture(t)
  const feature = await init(root)
  const repo = (await readFeature(feature)).workspace.repositories[1]
  await writeFile(path.join(root, 'apps/admin/item.txt'), 'admin version\n')
  await writeFile(path.join(child, 'item.txt'), 'student version\n')
  await unlink(path.join(child, 'remove.txt'))
  await writeFile(path.join(child, 'new.txt'), 'new\n')
  await writeFile(path.join(child, '遗漏.txt'), 'undeclared')
  const result = await recordCodeChanges(feature, ['apps/web/item.txt', 'apps/admin/item.txt', 'apps/web/remove.txt', 'apps/web/new.txt'])
  const byPath = new Map(result.files.map(f => [f.path, f]))
  assert.equal(byPath.get('apps/web/item.txt').status, 'modified')
  assert.equal(byPath.get('apps/web/remove.txt').status, 'deleted')
  assert.equal(byPath.get('apps/web/new.txt').status, 'added')
  assert.equal(byPath.get('apps/web/item.txt').repositoryId, repo.id)
  assert.deepEqual(result.undeclaredChanges, ['apps/web/遗漏.txt'])
  const patch = path.join(feature, 'artifacts/coding-changes/repositories', repo.id, 'changes.patch')
  assert.match(await readFile(patch, 'utf8'), /-base\n\+student version/)
  git(child, 'apply', '--reverse', '--check', patch)
})

test('a second uncommitted change inside the same submodule invalidates existing verification', async t => {
  const { root, child } = await fixture(t)
  const feature = await init(root)
  await writeFile(path.join(child, 'item.txt'), 'A')
  const snapshot = await captureVerificationSnapshot(feature, { schemaVersion: 2 })
  assert.equal((await verifySnapshot(feature, snapshot)).fresh, true)
  await writeFile(path.join(child, 'item.txt'), 'B')
  assert.equal((await verifySnapshot(feature, snapshot)).fresh, false)
})

function config() {
  return { schemaVersion: 1, repositories: [{ id: 'root', path: '.' }, { id: 'web-repo', path: 'apps/web' }],
    projects: [
      { id: 'admin', path: 'apps/admin', repositoryId: 'root' },
      { id: 'web', path: 'apps/web', repositoryId: 'web-repo', description: '学生作业', dependencies: ['admin'] }
    ] }
}

test('project scope includes consumers, requires joint acceptance and rejects cross-project tasks', () => {
  const status = { workspace: config() }
  const intake = { projectScope: { writeProjects: ['admin'], readProjects: [], verifyProjects: ['admin'] } }
  assert.throws(() => checkProjectScope(status, intake), /affected project/)
  intake.projectScope.verifyProjects.push('web')
  intake.projectScope.writeProjects.push('web')
  const delivery = { tasks: [{ id: 'T1', projectId: 'web', files: [{ path: 'apps/admin/item.txt' }] }],
    verification: { checks: [{ id: 'both', kind: 'engineering', projectIds: ['admin', 'web'] }], finalCheckIds: ['both'] } }
  assert.throws(() => checkProjectScope(status, intake, delivery), /outside project/)
  delivery.tasks[0].files[0].path = 'apps/web/item.txt'
  assert.throws(() => checkProjectScope(status, intake, delivery), /joint acceptance/)
  delivery.verification.checks[0].kind = 'acceptance'
  checkProjectScope(status, intake, delivery)
})

test('task context includes child files, and verification runs in its project directory', async t => {
  const { root, child } = await fixture(t)
  await writeFile(path.join(root, '.ai-dev/workspace.json'), JSON.stringify(config()))
  const feature = await init(root)
  const { root: temp, intake, delivery } = await acceptanceFixture()
  t.after(() => rm(temp, { recursive: true, force: true }))
  intake.projectScope = { writeProjects: ['web'], readProjects: ['admin'], verifyProjects: ['web'] }
  const task = delivery.tasks[0]
  task.projectId = 'web'
  task.files[0].path = 'apps/web/item.txt'
  for (const check of delivery.verification.checks) check.projectIds = ['web']
  const lint = delivery.verification.checks.find(check => check.id === 'lint')
  lint.args = ['-e', 'process.exit(process.cwd() === process.argv[1] ? 0 : 1)', child]
  for (const file of ['app.js','contract.json','fixture.json','tests/cases.spec.mjs','prd.md']) {
    await cp(path.join(temp, file), path.join(root, file))
  }
  await writeFile(path.join(feature, 'artifacts/analysis/intake.json'), JSON.stringify(intake))
  await writeFile(path.join(feature, 'artifacts/design/delivery.json'), JSON.stringify(delivery))
  const status = await readFeature(feature)
  status.state = 'VERIFYING'
  await writeFile(path.join(feature, 'status.json'), JSON.stringify(status))
  const brief = await prepareTask(feature, 'T1')
  assert.equal((await json(path.join(feature, brief.requestPath))).project.description, '学生作业')
  assert.ok((await json(path.join(feature, brief.beforeFilesPath))).others['apps/web/remove.txt'].sha256)
  const record = await runVerification(feature, { checkId: 'lint' })
  assert.equal(record.status, 'passed')
})

test('final review seals every patch, rejects stale records and preserves pre-repair files', async t => {
  const { root, child } = await fixture(t)
  const feature = await init(root)
  await writeFile(path.join(child, 'item.txt'), 'candidate')
  const changed = ['apps/web/item.txt']
  await recordCodeChanges(feature, changed)
  const review = await createReviewPackage(feature, { gate: 'final' })
  const pkg = await json(path.join(feature, review.manifestPath))
  const repo = pkg.repositories.find(r => r.path === 'apps/web')
  const patch = path.join(feature, repo.patchPath)
  const bytes = await readFile(patch)
  const snapshot = await readSnapshot(feature, review.snapshotId)
  assert.equal((await verifySnapshot(feature, snapshot)).fresh, true)
  await writeFile(patch, 'wrong patch')
  assert.equal((await verifySnapshot(feature, snapshot)).fresh, false)
  await assert.rejects(createReviewPackage(feature, { gate: 'final' }), { code: 'INVALID_REPOSITORY_EVIDENCE' })
  await writeFile(patch, bytes)
  await writeFile(path.join(child, 'item.txt'), 'new candidate')
  await assert.rejects(createReviewPackage(feature, { gate: 'final' }), { code: 'STALE_REPOSITORY_CHANGES' })
  const f = await acceptanceFixture()
  t.after(() => rm(f.root, { recursive: true, force: true }))
  await writeFile(path.join(feature, 'artifacts/analysis/intake.json'), JSON.stringify(f.intake))
  await writeFile(path.join(feature, 'artifacts/design/delivery.json'), JSON.stringify(f.delivery))
  const status = await readFeature(feature)
  status.state = 'VERIFYING'
  status.runtime.taskResults.T1 = { status: 'passed', reviewStatus: 'passed' }
  await writeFile(path.join(feature, 'status.json'), JSON.stringify(status))
  await openQaRound(feature, { actor: 'tester', expectedVersion: status.control.version, roundId: 'QA-1',
    taskIds: ['T1'], defects: [{ title: 'content', actual: 'A', expected: 'B', sourceRef: 'issue-1', requirementIds: ['FR-1'] }] })
  assert.deepEqual(await readFile(path.join(feature, 'revisions/qa/QA-1/repositories', repo.id, 'changes.patch')), bytes)
})

test('one repository can host nested projects with inferred dependencies and explicit scope', async t => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'monorepo-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  git(root, 'init', '-q', '-b', 'main')
  await cp('template/.ai-dev', path.join(root, '.ai-dev'), { recursive: true })
  await mkdir(path.join(root, 'a'))
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'host', dependencies: { shared: '*' } }))
  await writeFile(path.join(root, 'a/package.json'), JSON.stringify({ name: 'shared' }))
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'initial')
  const config = await suggestWorkspace(root)
  assert.equal(config.repositories.length, 1)
  assert.equal(config.projects.length, 2)
  assert.deepEqual(config.projects.find(p => p.id === 'host').dependencies, ['shared'])
  await writeFile(path.join(root, '.ai-dev/workspace.json'), JSON.stringify(config))
  const feature = await init(root)
  const status = await readFeature(feature)
  const intake = { projectScope: { writeProjects: ['shared'], readProjects: [], verifyProjects: ['shared', 'host'] } }
  const delivery = { tasks: [{ id: 'T1', projectId: 'shared', files: [{ path: 'a/package.json' }] }],
    verification: { checks: [{ id: 'both', kind: 'engineering', projectIds: ['shared', 'host'] }], finalCheckIds: ['both'] } }
  checkProjectScope(status, intake, delivery)
  await writeFile(path.join(root, 'a/package.json'), '{"name":"shared","version":"1.0.0"}')
  const result = await recordCodeChanges(feature, ['a/package.json'])
  assert.equal(result.repositories.length, 1)
  assert.equal(result.files.find(f => f.path === 'a/package.json').status, 'modified')
  await writeFile(path.join(root, '.ai-dev/workspace.json'), JSON.stringify(config, null, 2))
  await assert.rejects(recordCodeChanges(feature, ['a/package.json']), /workspace.json changed/)
})
