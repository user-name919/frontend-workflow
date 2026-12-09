import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { access, constants, mkdir } from 'node:fs/promises'
import path from 'node:path'

// Unattended runs need shell, network (dev server, IM CLI) and several repositories,
// so each CLI is started with its own "no approval prompts" switch.
export const DEFAULT_COMMANDS = {
  codex: ['codex', 'exec', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', '-C', '{cwd}', '{prompt}'],
  cursor: ['cursor-agent', '-p', '--force', '{prompt}'],
  claude: ['claude', '-p', '--dangerously-skip-permissions', '{prompt}']
}

export function buildCommand(template, variables) {
  return template.map(part => part.replace(/\{(prompt|cwd)\}/g, (_, key) => variables[key]))
}

export function commandFor(config, agent) {
  return config.agentCommands?.[agent] || DEFAULT_COMMANDS[agent] || null
}

export async function isAvailable(binary, env = process.env) {
  if (path.isAbsolute(binary)) {
    return access(binary, constants.X_OK).then(() => true, () => false)
  }
  const extensions = process.platform === 'win32' ? (env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : ['']
  for (const directory of (env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      if (await access(path.join(directory, binary + extension), constants.X_OK).then(() => true, () => false)) return true
    }
  }
  return false
}

export async function runAgent(template, { prompt, cwd, timeoutMs, logFile, env = process.env }) {
  const [binary, ...args] = buildCommand(template, { prompt, cwd })
  await mkdir(path.dirname(logFile), { recursive: true })
  const log = createWriteStream(logFile, { flags: 'a' })
  log.write(`\n===== ${new Date().toISOString()} ${binary} =====\n`)

  return new Promise(resolve => {
    const windows = process.platform === 'win32'
    const child = spawn(binary, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: !windows, shell: windows })
    child.stdout.pipe(log, { end: false })
    child.stderr.pipe(log, { end: false })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      // Kill the whole group so dev servers started by the agent do not survive.
      try {
        if (windows) child.kill()
        else process.kill(-child.pid, 'SIGKILL')
      } catch {}
    }, timeoutMs)
    const finish = code => {
      clearTimeout(timer)
      log.end()
      resolve({ code, timedOut })
    }
    child.on('error', error => {
      log.write(`spawn error: ${error.message}\n`)
      finish(-1)
    })
    child.on('close', finish)
  })
}
