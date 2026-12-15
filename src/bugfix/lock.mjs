import { randomUUID } from 'node:crypto'
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

async function readOwner(file) {
  const owner = await readFile(file, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  return owner === null ? null : JSON.parse(owner)
}

function livePid(owner) {
  const pid = owner?.pid
  if (!Number.isSafeInteger(pid) || pid <= 0) return null
  try {
    process.kill(pid, 0)
    return pid
  } catch (error) {
    return error.code === 'EPERM' ? pid : null
  }
}

export async function lockHolder(file) {
  return livePid(await readOwner(file))
}

export async function takeLock(file) {
  await mkdir(path.dirname(file), { recursive: true })
  const ticket = `${file}.${randomUUID()}`
  await writeFile(ticket, JSON.stringify({ pid: process.pid }), { flag: 'wx', mode: 0o600 })
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        // 先写好所有者，再通过硬链接争抢锁，读者不会看到刚创建但还没写完的锁。
        await link(ticket, file)
        return () => rm(file)
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
        if (await lockHolder(file)) return null
        // 清理旧锁前用一个短锁串行化清理者，再读一次，避免删掉其他进程刚拿到的锁。
        const cleanup = `${file}.cleanup`
        try {
          await mkdir(cleanup)
        } catch (cleanupError) {
          if (cleanupError.code === 'EEXIST') return null
          throw cleanupError
        }
        try {
          const owner = await readOwner(file)
          if (owner && !livePid(owner)) await rm(file, { force: true })
        } finally {
          await rm(cleanup, { recursive: true })
        }
      }
    }
    return null
  } finally {
    await rm(ticket, { force: true })
  }
}

export async function withLock(file, action, attempts = 200) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const release = await takeLock(file)
    if (release) {
      try {
        return await action()
      } finally {
        await release()
      }
    }
    await delay(25)
  }
  throw new Error('本地状态正在更新，请稍后重试')
}
