import { execFile as execFileCallback } from 'node:child_process'
import { cp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { paths } from './config.mjs'

const execFile = promisify(execFileCallback)
export const LABEL = 'com.frontend-work-flow.bugfix'
export const TASK_NAME = 'FrontendWorkFlowBugfix'

const xml = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

export function buildPlist({ node, script, intervalSeconds, logFile, env }) {
  const variables = Object.entries(env).map(([key, value]) => `    <key>${xml(key)}</key><string>${xml(value)}</string>`).join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(node)}</string><string>${xml(script)}</string></array>
  <key>StartInterval</key><integer>${intervalSeconds}</integer>
  <key>RunAtLoad</key><true/>
  <key>EnvironmentVariables</key>
  <dict>
${variables}
  </dict>
  <key>StandardOutPath</key><string>${xml(logFile)}</string>
  <key>StandardErrorPath</key><string>${xml(logFile)}</string>
</dict>
</plist>
`
}

export function buildSchtasksArgs({ node, script, minutes }) {
  return ['/Create', '/F', '/SC', 'MINUTE', '/MO', String(minutes), '/TN', TASK_NAME, '/TR', `"${node}" "${script}"`]
}

function plistPath() {
  return path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`)
}

// The scheduler must point at a stable location, not the npx cache, so the runtime is copied into the user home.
export async function installRuntime(home) {
  const runtime = paths(home).runtime
  await rm(runtime, { recursive: true, force: true })
  const source = path.dirname(fileURLToPath(import.meta.url))
  await cp(source, runtime, { recursive: true })
  // Bug screenshots live behind the Zeus login; reuse the workflow's existing fetcher.
  const scripts = path.resolve(source, '../../template/.ai-dev/scripts')
  await mkdir(path.join(runtime, 'zeus', 'lib'), { recursive: true })
  for (const file of ['zeus-images.mjs', path.join('lib', 'zeus-browser.mjs')]) {
    await cp(path.join(scripts, file), path.join(runtime, 'zeus', file)).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
  }
  return runtime
}

export async function startScheduler(home, config, platform = process.platform) {
  const locations = paths(home)
  const script = path.join(await installRuntime(home), 'poll.mjs')
  await mkdir(locations.logs, { recursive: true })
  const minutes = Math.max(1, Math.round(config.pollIntervalMinutes))

  if (platform === 'darwin') {
    const env = { PATH: process.env.PATH || '' }
    if (process.env.FRONTEND_WORK_FLOW_HOME) env.FRONTEND_WORK_FLOW_HOME = process.env.FRONTEND_WORK_FLOW_HOME
    const plist = buildPlist({ node: process.execPath, script, intervalSeconds: minutes * 60, logFile: path.join(locations.logs, 'poll.log'), env })
    let file = plistPath()
    let note = ''
    try {
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, plist)
    } catch (error) {
      if (!['EACCES', 'EPERM'].includes(error.code)) throw error
      // LaunchAgents is not writable for this user: load from the state directory instead.
      note = `\n注意：${path.dirname(file)} 不可写，任务已从 ${locations.home} 加载，重启电脑后需重新执行 bugfix start。修复目录权限后可永久生效：sudo chown $(id -un) ${path.dirname(file)}`
      file = path.join(locations.home, `${LABEL}.plist`)
      await writeFile(file, plist)
    }
    const domain = `gui/${process.getuid()}`
    await execFile('launchctl', ['bootout', `${domain}/${LABEL}`]).catch(() => {})
    await execFile('launchctl', ['bootstrap', domain, file])
    return `已登记 launchd 定时任务，每 ${minutes} 分钟轮询一次。日志：${path.join(locations.logs, 'poll.log')}${note}`
  }
  if (platform === 'win32') {
    await execFile('schtasks', buildSchtasksArgs({ node: process.execPath, script, minutes }))
    return `已登记 Windows 任务计划「${TASK_NAME}」，每 ${minutes} 分钟轮询一次。`
  }
  return `当前系统不支持自动登记。请自行添加 cron：*/${minutes} * * * * ${process.execPath} ${script}`
}

export async function stopScheduler(platform = process.platform) {
  if (platform === 'darwin') {
    await execFile('launchctl', ['bootout', `gui/${process.getuid()}/${LABEL}`]).catch(() => {})
    await rm(plistPath(), { force: true })
    return '已取消 launchd 定时任务。'
  }
  if (platform === 'win32') {
    await execFile('schtasks', ['/Delete', '/F', '/TN', TASK_NAME]).catch(() => {})
    return `已删除 Windows 任务计划「${TASK_NAME}」。`
  }
  return '当前系统没有自动登记的任务，请自行移除 cron。'
}

export async function schedulerRunning(platform = process.platform) {
  try {
    if (platform === 'darwin') await execFile('launchctl', ['print', `gui/${process.getuid()}/${LABEL}`])
    else if (platform === 'win32') await execFile('schtasks', ['/Query', '/TN', TASK_NAME])
    else return false
    return true
  } catch {
    return false
  }
}
