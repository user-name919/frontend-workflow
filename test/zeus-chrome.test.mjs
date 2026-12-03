import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { openChrome } from '../template/.ai-dev/scripts/lib/zeus-browser.mjs'
import { zeusImages } from '../template/.ai-dev/scripts/zeus-images.mjs'
import { prepareZeusRuntime } from '../src/zeus-runtime.mjs'

// 显式启用的桌面集成测试。真实 Chrome 和独立会话连接本地模拟站点。
test('Chrome completes login, reuses it after restart and recovers after server expiry', {
  skip: !process.env.WORKFLOW_TEST_ZEUS_CHROME,
  timeout: 90000
}, async t => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'zeus-chrome-'))
  t.after(() => rm(homeDir, { recursive: true, force: true }))
  const packageRoot = fileURLToPath(new URL('..', import.meta.url))
  assert.match(await prepareZeusRuntime({ packageRoot, homeDir }), /就绪/)
  let generation = 1
  let image
  const server = createServer((request, response) => {
    if (request.url === '/signin' && request.method === 'POST') {
      response.setHeader('set-cookie', 'fixture=' + generation + '; Path=/; Max-Age=3600; HttpOnly; SameSite=Lax')
      response.end('signed in')
    } else if (request.headers.cookie?.split('; ').includes('fixture=' + generation)) {
      response.setHeader('content-type', 'image/png')
      response.end(image)
    } else {
      response.setHeader('content-type', 'text/html')
      response.end('<html><form action="/signin" method="post"><button>Login</button></form></html>')
    }
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const local = 'http://127.0.0.1:' + server.address().port
  const map = url => local + new URL(url).pathname
  let opened = 0
  const launch = async options => {
    const context = await openChrome(options)
    opened++
    const page = context.pages()[0] || await context.newPage()
    if (!image) {
      const data = await page.evaluate(() => document.createElement('canvas').toDataURL('image/jpeg'))
      image = Buffer.from(data.split(',')[1], 'base64')
    }
    // 仅测试适配地址和模拟人点击。取图、登录循环、Cookie 持久化均使用真实实现。
    return {
      request: { get: (url, config) => context.request.get(map(url), config) },
      pages: () => [{
        goto: async (url, config) => {
          await page.goto(map(url), config)
          await page.getByRole('button', { name: 'Login' }).click()
        },
        isClosed: () => page.isClosed()
      }],
      close: () => context.close()
    }
  }
  const fetch = (id, command = 'fetch') => zeusImages({
    command, homeDir, feature: homeDir, launch,
    bug: { id, steps: '<img src="/data/upload/1/' + id + '.png">' }
  })
  assert.equal((await fetch(1)).notify, true)
  assert.equal((await fetch(1)).notify, false)
  const initial = await fetch(1, 'login')
  assert.equal(initial.status, 'ready')
  assert.deepEqual(await readFile(initial.images[0].file), image)
  assert.match(initial.images[0].file, /\.jpg$/)
  assert.equal((await fetch(2)).status, 'ready')
  const before = opened
  assert.equal((await fetch(2)).status, 'ready')
  assert.equal(opened, before)
  generation++
  assert.equal((await fetch(3)).notify, true)
  assert.equal((await fetch(4)).notify, false)
  assert.equal((await fetch(3, 'login')).images.length, 2)
  assert.equal((await fetch(4)).status, 'ready')
})
