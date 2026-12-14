import { createHash, randomUUID } from 'node:crypto'
import { access, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { browserPaths, imageType, openChrome, readAttachment, waitForLogin, zeusOrigin } from './lib/zeus-browser.mjs'

// 奥丁/宙斯 steps 现状：截图多为腾讯云 COS 公网直链；旧单可能仍是本站 /data/upload。
function isCosImageUrl(url) {
  return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash &&
    /^[\w.-]+\.cos\.[\w-]+\.myqcloud\.com$/i.test(url.hostname) &&
    /^\/(?:[\w.-]+\/)*[\w.-]+\.(?:png|jpe?g)$/i.test(url.pathname)
}

function isZeusUploadUrl(url) {
  return url.origin === zeusOrigin && !url.username && !url.password && !url.search && !url.hash &&
    /^\/data\/upload\/(?:[\w-]+\/)*[\w.-]+\.(?:png|jpe?g)$/i.test(url.pathname)
}

function normalizeImageUrl(source) {
  const url = new URL(source, zeusOrigin)
  if (isCosImageUrl(url)) return { kind: 'cos', href: url.href }
  if (isZeusUploadUrl(url)) return { kind: 'zeus', href: url.href }
  throw new Error('仅支持 COS 直链或宙斯上传目录下的 PNG 和 JPEG')
}

function parseBug(bug) {
  const id = String(bug?.id ?? '')
  if (!/^[a-zA-Z0-9][\w-]{0,79}$/.test(id) || typeof bug.steps !== 'string') {
    throw new Error('需要一条含有 id 和 steps 的宙斯 Bug 对象')
  }
  const urls = new Set()
  let unsupported = 0
  const html = bug.steps.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
  for (const [tag] of html.matchAll(/<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const attributes = tag.slice(4, -1).matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)
    const src = Array.from(attributes).find(([, name]) => name.toLowerCase() === 'src')
    try {
      if (!src) throw new Error('缺少图片地址')
      urls.add(normalizeImageUrl(src[2] ?? src[3] ?? src[4] ?? '').href)
    } catch {
      unsupported++
    }
  }
  return { id, urls: [...urls], unsupported }
}

async function downloadDirect(url) {
  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20000) })
  if (!response.ok) throw new Error('附件返回 HTTP ' + response.status)
  const bytes = Buffer.from(await response.arrayBuffer())
  const extension = imageType(bytes)
  if (!extension) throw new Error('响应内容未经识别，仅支持 PNG 和 JPEG 图片')
  return { extension, bytes }
}

function jobFor(directory, id, url) {
  const key = createHash('sha256').update(url).digest('hex')
  const base = path.join(directory, id, key)
  return { id, url, base, pending: base + '.pending.json' }
}

async function atomicWrite(file, data) {
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, data, { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

async function cachedImage(job) {
  for (const ext of ['jpg', 'png']) {
    const file = job.base + '.' + ext
    try {
      if (imageType(await readFile(file)) === ext) return file
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
}

async function pendingJobs(directory) {
  const jobs = []
  let folders
  try {
    folders = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return jobs
    throw error
  }
  for (const folder of folders.filter(entry => entry.isDirectory() && /^[a-zA-Z0-9][\w-]{0,79}$/.test(entry.name))) {
    for (const file of await readdir(path.join(directory, folder.name))) {
      if (!/^[a-f0-9]{64}\.pending\.json$/.test(file)) continue
      const pending = path.join(directory, folder.name, file)
      try {
        const { url } = JSON.parse(await readFile(pending, 'utf8'))
        const job = jobFor(directory, folder.name, normalizeImageUrl(url).href)
        if (pending !== job.pending) throw new Error('待取附件记录与文件名不一致')
        jobs.push(job)
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    }
  }
  return jobs
}

async function loginNotice(marker) {
  await mkdir(path.dirname(marker), { recursive: true, mode: 0o700 })
  try {
    await writeFile(marker, '', { flag: 'wx', mode: 0o600 })
    return true
  } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  }
}

// fetch 接收单条已选中的 Bug。login 和 resume 处理本需求之前留下的待取记录。
export async function zeusImages({ command, feature, bug, homeDir, launch = openChrome }) {
  if (!['fetch', 'login', 'resume'].includes(command)) throw new Error('未知的取图操作')
  if (!(await stat(feature)).isDirectory()) throw new Error('需求目录不存在')
  const directory = path.resolve(feature, 'artifacts/zeus-images')
  const marker = path.join(browserPaths(homeDir).root, 'login-required')
  const results = []
  let jobs
  let unsupported = 0
  if (command === 'fetch') {
    const parsed = parseBug(bug)
    unsupported = parsed.unsupported
    jobs = parsed.urls.map(url => jobFor(directory, parsed.id, url))
  } else {
    jobs = await pendingJobs(directory)
  }

  const pending = []
  for (const job of jobs) {
    const file = await cachedImage(job)
    if (file) {
      results.push({ id: job.id, url: job.url, file })
      await rm(job.pending, { force: true })
    } else {
      // 先落待取记录，再下载或启动浏览器。中断后 resume 可以重新处理整批。
      if (command === 'fetch') {
        await mkdir(path.dirname(job.base), { recursive: true, mode: 0o700 })
        await atomicWrite(job.pending, JSON.stringify({ url: job.url }))
      }
      pending.push(job)
    }
  }

  const errors = []
  const cosPending = []
  const zeusPending = []
  for (const job of pending) {
    if (normalizeImageUrl(job.url).kind === 'cos') cosPending.push(job)
    else zeusPending.push(job)
  }

  for (const job of cosPending) {
    try {
      const result = await downloadDirect(job.url)
      const file = job.base + '.' + result.extension
      await mkdir(path.dirname(job.base), { recursive: true, mode: 0o700 })
      await atomicWrite(file, result.bytes)
      results.push({ id: job.id, url: job.url, file })
      await rm(job.pending, { force: true })
    } catch (error) {
      errors.push({ id: job.id, url: job.url, message: error.message.split('\n')[0] })
    }
  }

  const base = { images: results, unsupported, errors }
  if (!zeusPending.length) return { ...base, status: errors.length || unsupported ? 'incomplete' : 'ready' }
  if (command !== 'login') {
    try {
      await access(marker)
      return { ...base, status: 'login_required', notify: false }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }

  let context
  try {
    context = await launch({ homeDir, interactive: command === 'login' })
  } catch (error) {
    return { ...base, status: 'incomplete', errors: [...errors, { message: error.message.split('\n')[0] }] }
  }
  try {
    for (const job of zeusPending) {
      try {
        let result = await readAttachment(context, job.url)
        if (result.status === 'login_required' && command === 'login') {
          result = await waitForLogin(context, job.url)
        }
        if (result.status === 'login_required') {
          return { ...base, errors, status: 'login_required', notify: await loginNotice(marker) }
        }
        const file = job.base + '.' + result.extension
        await atomicWrite(file, result.bytes)
        results.push({ id: job.id, url: job.url, file })
        await rm(job.pending, { force: true })
        if (command === 'login') await rm(marker, { force: true })
      } catch (error) {
        errors.push({ id: job.id, url: job.url, message: error.message.split('\n')[0] })
      }
    }
  } finally {
    await context.close()
  }
  return { ...base, errors, status: errors.length || unsupported ? 'incomplete' : 'ready' }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [command, feature, source] = process.argv.slice(2)
    if (!feature || (command === 'fetch' && !source)) {
      throw new Error('用法：zeus-images.mjs fetch <需求目录> <Bug.json>，或 login / resume <需求目录>')
    }
    const bug = command === 'fetch' ? JSON.parse(await readFile(source, 'utf8')) : undefined
    const report = await zeusImages({ command, feature, bug })
    console.log(JSON.stringify(report))
    if (report.notify) {
      console.error('宙斯附件需要登录。请运行 node .ai-dev/scripts/zeus-images.mjs login ' + JSON.stringify(feature))
    }
    process.exitCode = report.status === 'ready' ? 0 : report.status === 'login_required' ? 2 : 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
