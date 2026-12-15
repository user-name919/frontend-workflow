import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { ActionError } from './control.mjs'

const run = promisify(execFile)
const macPicker = `activate
try
  return POSIX path of (choose folder with prompt "选择 Git 仓库文件夹")
on error number -128
  return ""
end try`

const windowsPicker = `
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$owner = [System.Windows.Forms.Form]::new()
$owner.TopMost = $true
$dialog = [System.Windows.Forms.FolderBrowserDialog]::new()
$dialog.Description = '选择 Git 仓库文件夹'
$dialog.ShowNewFolderButton = $false
try {
  if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::WriteLine($dialog.SelectedPath)
  }
} finally {
  $dialog.Dispose()
  $owner.Dispose()
}`

export async function chooseFolder(platform = process.platform, execute = run) {
  let command
  if (platform === 'darwin') {
    command = ['/usr/bin/osascript', ['-e', macPicker]]
  } else if (platform === 'win32') {
    // PowerShell 的 EncodedCommand 用 UTF-16LE，避免系统代码页破坏中文提示。
    const encoded = Buffer.from(windowsPicker, 'utf16le').toString('base64')
    command = ['powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded]]
  } else {
    throw new ActionError('此系统暂不支持文件夹选择，请手动填写绝对路径', 501)
  }
  const [file, args] = command
  let stdout
  try {
    ({ stdout } = await execute(file, args, { timeout: 120_000 }))
  } catch {
    throw new ActionError('无法完成文件夹选择，请重试或手动填写绝对路径', 503)
  }
  // 只去掉命令输出的行尾，保留路径自身的空格等字符。
  const selected = stdout.replace(/\r?\n$/, '')
  if (!selected) return null
  const normalize = platform === 'win32' ? path.win32 : path.posix
  if (!normalize.isAbsolute(selected)) throw new ActionError('系统未返回文件夹绝对路径，请手动填写', 503)
  return normalize.normalize(selected)
}
