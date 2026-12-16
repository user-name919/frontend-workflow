import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createFeatureWorkspace } from '../template/.ai-dev/scripts/init-change.mjs'
import { recordCodeChanges } from '../template/.ai-dev/scripts/record-code-changes.mjs'
import { captureVerificationSnapshot } from '../template/.ai-dev/scripts/lib/acceptance.mjs'
import { verifySnapshot } from '../template/.ai-dev/scripts/lib/snapshots.mjs'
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
