import { chmod, mkdir, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

export const coreVersion = '1.62.1'
export const zeusOrigin = 'https://pmp.speiyou.cn'

export function browserPaths(homeDir = os.homedir()) {
  const root = path.join(homeDir, '.frontend-work-flow', 'zeus')
  return { root, driver: path.join(root, 'playwright-core-' + coreVersion), profile: path.join(root, 'chrome-profile') }
}

export async function hasDriver(driver) {
  try {
    const manifest = JSON.parse(await readFile(path.join(driver, 'package.json'), 'utf8'))
    return manifest.name === 'playwright-core' && manifest.version === coreVersion
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

export function imageType(bytes) {
  if (bytes.length >= 45 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
      bytes.toString('ascii', 12, 16) === 'IHDR' && bytes.subarray(-8).equals(Buffer.from('49454e44ae426082', 'hex'))) return 'png'
  if (bytes.length >= 12 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff &&
      bytes.lastIndexOf(Buffer.from([0xff, 0xd9])) > 3) return 'jpg'
  return null
}

export async function openChrome({ homeDir, interactive }) {
  if (Number(process.versions.node.split('.')[0]) < 20) throw new Error('宙斯取图需要 Node.js 20 或更高版本')
  const { driver, profile } = browserPaths(homeDir)
  if (!await hasDriver(driver)) throw new Error('缺少取图驱动，请重新执行工作流 install 或 setup')
  const { chromium } = await import(pathToFileURL(path.join(driver, 'index.mjs')).href)
  await mkdir(profile, { recursive: true, mode: 0o700 })
  await chmod(profile, 0o700)
  try {
    return await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: !interactive })
  } catch (error) {
    if (/ProcessSingleton|SingletonLock|profile.*in use/i.test(error.message)) {
      throw new Error('取图专用 Chrome 正在使用，请等当前取图或登录结束后重试')
    }
    throw new Error('取图专用 Chrome 启动失败，请确认已安装 Google Chrome。' + error.message.split('\n')[0])
  }
}

// 只向已确认的附件地址发 GET。浏览器上下文负责携带本站的会话，重定向由交互登录处理。
export async function readAttachment(context, url) {
  const response = await context.request.get(url, { maxRedirects: 0, timeout: 20000 })
  try {
    const status = response.status()
    const headers = response.headers()
    const destination = new URL(headers.location || url, url)
    if (status === 401 || (status >= 300 && status < 400 && isLoginLocation(destination))) {
      return { status: 'login_required' }
    }
    if (status !== 200) throw new Error('附件返回 HTTP ' + status)
    const bytes = await response.body()
    const extension = imageType(bytes)
    if (extension) return { status: 'ready', extension, bytes }
    const snippet = bytes.subarray(0, 16000).toString('utf8')
    if (/<(?:!doctype\s+html|html|script|form|meta)\b/i.test(snippet) &&
        /(?:\bsso\b|passport|\blogin\b|统一登录|统一认证|请登录|login\.100tal)/i.test(snippet)) {
      return { status: 'login_required' }
    }
    throw new Error('响应内容未经识别，仅支持 PNG 和 JPEG 图片')
  } finally {
    await response.dispose()
  }
}

function isLoginLocation(url) {
  return url.protocol === 'https:' &&
    (url.hostname === 'sso.100tal.com' || (url.origin === zeusOrigin && /login|sso|passport/i.test(url.pathname)))
}

export async function waitForLogin(context, url) {
  const page = context.pages()[0] || await context.newPage()
  try {
    await page.goto(url, { waitUntil: 'commit', timeout: 30000 })
  } catch (error) {
    if (!isLoginLocation(new URL(page.url()))) throw error
  }
  const deadline = Date.now() + 180000
  while (!page.isClosed() && Date.now() < deadline) {
    const response = await readAttachment(context, url)
    if (response.status === 'ready') return response
    await delay(2000)
  }
  return { status: 'login_required' }
}
