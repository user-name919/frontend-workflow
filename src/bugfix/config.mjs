import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { withLock } from './lock.mjs'

export const DEFAULTS = {
  workCode: null,
  notifyTo: null,
  api: {
    url: 'https://flow.speiyou.cn/cloudstream/thirdApi/getWorkflowTestBugsThird',
    authorization: '0254505138836ad899ee5b0fa8d79ef9',
    pageSize: 50,
    afterParam: 'afterId'
  },
  pollIntervalMinutes: 5,
  agents: ['codex', 'cursor', 'claude'],
  agentCommands: {},
  agentTimeoutMinutes: 40,
  dailyLimit: 20,
  maxRounds: 2,
  editor: null,
  products: {}
}

export function resolveHome(explicit) {
  return explicit || process.env.FRONTEND_WORK_FLOW_HOME || path.join(os.homedir(), '.frontend-work-flow')
}

export function paths(home) {
  return {
    home,
    config: path.join(home, 'config.json'),
    bugs: path.join(home, 'bugs'),
    ledger: path.join(home, 'bugs', 'ledger.json'),
    lock: path.join(home, 'bugs', 'lock.json'),
    queryLock: path.join(home, 'bugs', 'query.lock'),
    worktrees: path.join(home, 'worktrees'),
    repoNotes: path.join(home, 'repos'),
    runtime: path.join(home, 'runtime'),
    logs: path.join(home, 'logs')
  }
}

export function bugDir(home, id) {
  return path.join(paths(home).bugs, `BUG-${id}`)
}

export async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return fallback
    throw error
  }
}

export async function writeJson(file, value, options) {
  await mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, options)
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}

export async function loadConfig(home) {
  const user = await readJson(paths(home).config, {})
  return {
    ...DEFAULTS,
    ...user,
    api: { ...DEFAULTS.api, ...user.api },
    notifyTo: user.notifyTo || user.workCode || null
  }
}

export async function updateConfig(home, mutate) {
  const file = paths(home).config
  return withLock(`${file}.lock`, async () => {
    const user = await readJson(file, {})
    mutate(user)
    await writeJson(file, user)
    return user
  })
}

export const CONFIG_HINT = '尚未配置工号。请执行：npx --yes github:user-name919/frontend-workflow bugfix config --work-code <你的工号>\n工号同时用于 bug 查询接口入参和修复结果的知音楼通知目标。'
