import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { browserPaths, coreVersion } from '../template/.ai-dev/scripts/lib/zeus-browser.mjs'
import { zeusImages } from '../template/.ai-dev/scripts/zeus-images.mjs'
import { runCli } from '../src/installer.mjs'
import { prepareZeusRuntime } from '../src/zeus-runtime.mjs'
import { fileURLToPath } from 'node:url'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXS8AAAAASUVORK5CYII=', 'base64')
const jpg = Buffer.from('ffd8ffe000104a464946000101ffd9', 'hex')
const first = '/data/upload/1/202611/a.png'
const second = '/data/upload/1/202611/b.png'
const bug = { id: 17, steps: '<img alt="a > b" src="' + first + '"><img SRC=' + second + '><img src="' + first + '">' }

function fakeResponse(bytes, status = 200, headers = {}) {
  return { body: async () => bytes, status: () => status, headers: () => headers, dispose: async () => {} }
}

async function fixture(t) {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'zeus-test-'))
  t.after(() => rm(homeDir, { recursive: true, force: true }))
  return { homeDir, feature: homeDir }
}

test('package and shared runtime pin match, optional feature leaves Node 18 workflow available', async () => {
  const manifest = JSON.parse(await readFile(path.join(packageRoot, 'package.json'), 'utf8'))
  assert.equal(manifest.optionalDependencies['playwright-core'], coreVersion)
  assert.match(await prepareZeusRuntime({ nodeMajor: 18 }), /Node.js 20/)
})

test('login expiry queues all images, notifies once and resumes after interactive login', async t => {
  const dirs = await fixture(t)
  let authenticated = false
  const requests = []
  const modes = []
  let closed = 0
  const launch = async ({ interactive }) => {
    modes.push(interactive)
    return {
      request: { get: async url => {
        requests.push(url)
        if (!authenticated) return fakeResponse(Buffer.from('<html><script>location.href="/user-login.html"</script></html>'))
        return fakeResponse(url.endsWith(first) ? jpg : png, 200, { 'content-type': 'image/png' })
      } },
      pages: () => [{ goto: async () => { authenticated = true }, isClosed: () => false }],
      close: async () => { closed++ }
    }
  }
  const invoke = (command, data = bug) => zeusImages({ ...dirs, command, bug: data, launch })
  const waiting = await invoke('fetch')
  assert.equal(waiting.status, 'login_required')
  assert.equal(waiting.notify, true)
  assert.equal((await invoke('fetch')).notify, false)
  const extra = { id: 18, steps: '<img src="' + first + '">' }
  assert.equal((await invoke('fetch', extra)).notify, false)
  assert.equal(requests.length, 1)
  const resumed = await invoke('login')
  assert.equal(resumed.status, 'ready')
  assert.equal(resumed.images.length, 3)
  for (const image of resumed.images) {
    assert.equal(path.extname(image.file), image.url.endsWith(first) ? '.jpg' : '.png')
    assert.deepEqual(await readFile(image.file), image.url.endsWith(first) ? jpg : png)
  }
  const count = requests.length
  assert.equal((await invoke('fetch')).images.length, 2)
  assert.equal((await invoke('resume')).images.length, 0)
  assert.equal(requests.length, count)
  assert.deepEqual(modes, [false, true])
  assert.equal(closed, 2)
})

test('forbidden, missing, unknown HTML and truncated images remain pending, retry preserves completed images', async t => {
  const dirs = await fixture(t)
  const requests = []
  let response = fakeResponse(Buffer.alloc(0), 403)
  const launch = async () => ({
    request: { get: async url => {
      requests.push(url)
      return url.endsWith(first) ? fakeResponse(png) : response
    } },
    close: async () => {}
  })
  const invoke = command => zeusImages({ ...dirs, command, bug, launch })
  const partial = await invoke('fetch')
  assert.equal(partial.images.length, 1)
  assert.equal(partial.status, 'incomplete')
  assert.match(partial.errors[0].message, /403/)
  for (const invalid of [fakeResponse(Buffer.alloc(0), 404), fakeResponse(Buffer.from('<html>服务器错误</html>')),
    fakeResponse(png.subarray(0, 30))]) {
    response = invalid
    assert.equal((await invoke('resume')).status, 'incomplete')
  }
  response = fakeResponse(jpg)
  const retried = await invoke('resume')
  assert.equal(retried.status, 'ready')
  assert.equal(retried.images.length, 1)
  assert.equal(requests.filter(url => url.endsWith(first)).length, 1)
})

test('only real img src attributes from COS or the Zeus upload directory can schedule requests', async t => {
  const dirs = await fixture(t)
  const launch = () => assert.fail('不应启动 Chrome')
  const invoke = bug => zeusImages({ ...dirs, command: 'fetch', bug, launch })
  assert.equal((await invoke({ id: 1, steps: '<!-- <img src="/a.png"> --><script>"<img src=b>"</script>文字' })).status, 'ready')
  const blocked = await invoke({ id: 2, steps: '<img data-src="' + first + '"><img src="//outside.example/a.png"><img src="/data/upload/x.svg">' })
  assert.equal(blocked.unsupported, 3)
  assert.equal(blocked.status, 'incomplete')
  await assert.rejects(invoke({ id: '../other', steps: '' }), /Bug 对象/)
})

test('COS image URLs download directly without Chrome; Zeus upload remains the fallback', async t => {
  const dirs = await fixture(t)
  const cos = 'https://application-rd-ai-1252161091.cos.ap-beijing.myqcloud.com/zeusBug/2026/11/26/demo.png'
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  let fetched = 0
  globalThis.fetch = async (url) => {
    fetched += 1
    assert.equal(String(url), cos)
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength)
    }
  }
  const ready = await zeusImages({
    ...dirs,
    command: 'fetch',
    bug: { id: 9, steps: `<img src="${cos}">` },
    launch: () => assert.fail('COS 直链不应启动 Chrome')
  })
  assert.equal(ready.status, 'ready')
  assert.equal(ready.images.length, 1)
  assert.equal(fetched, 1)
  assert.deepEqual(await readFile(ready.images[0].file), png)

  const mixed = await zeusImages({
    ...dirs,
    command: 'fetch',
    bug: { id: 10, steps: `<img src="${cos}"><img src="${first}">` },
    launch: async () => ({
      request: { get: async () => fakeResponse(jpg) },
      close: async () => {}
    })
  })
  assert.equal(mixed.status, 'ready')
  assert.equal(mixed.images.length, 2)
})

test('known SSO redirect queues without following it, unrelated redirect is reported', async t => {
  const dirs = await fixture(t)
  let destination = 'https://example.org/'
  const launch = async () => ({
    request: { get: async (url, options) => {
      assert.equal(options.maxRedirects, 0)
      return fakeResponse(Buffer.alloc(0), 302, { location: destination })
    } }, close: async () => {}
  })
  const invoke = () => zeusImages({ ...dirs, command: 'fetch', bug, launch })
  assert.equal((await invoke()).status, 'incomplete')
  destination = 'https://sso.100tal.com/login'
  assert.equal((await invoke()).status, 'login_required')
})

test('setup installs project entry and shares one stable driver with install', async t => {
  const dirs = await fixture(t)
  try { await access(path.join(packageRoot, 'node_modules/playwright-core/package.json')) }
  catch { return t.skip('可选驱动未安装') }
  if (Number(process.versions.node.split('.')[0]) < 20) return t.skip('取图需要 Node 20+')
  const options = { packageRoot, homeDir: dirs.homeDir, stdout: () => {} }
  const target = path.join(dirs.homeDir, 'business')
  const result = await runCli(['setup', target], options)
  assert.match(result.zeusRuntime, /就绪/)
  const driver = browserPaths(dirs.homeDir).driver
  await access(path.join(driver, 'index.mjs'))
  await access(path.join(target, '.ai-dev/scripts/zeus-images.mjs'))
  assert.match((await runCli(['install'], options)).zeusRuntime, /就绪/)
  const again = await runCli(['setup', target], options)
  assert.equal(again.copied.length, 0)
  await assert.rejects(access(path.join(target, 'node_modules')))
  await assert.rejects(access(browserPaths(dirs.homeDir).profile))
})


test('browser startup failure is machine readable and all attachments remain retryable', async t => {
  const dirs = await fixture(t)
  const failure = await zeusImages({ ...dirs, command: 'fetch', bug, launch: async () => {
    throw new Error('取图专用 Chrome 启动失败')
  } })
  assert.equal(failure.status, 'incomplete')
  assert.match(failure.errors[0].message, /Chrome/)
  const retried = await zeusImages({ ...dirs, command: 'resume', launch: async () => ({
    request: { get: async () => fakeResponse(png) }, close: async () => {}
  }) })
  assert.equal(retried.status, 'ready')
  assert.equal(retried.images.length, 2)
})
