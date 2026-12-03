import { cp, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { browserPaths, coreVersion, hasDriver } from '../template/.ai-dev/scripts/lib/zeus-browser.mjs'

export async function prepareZeusRuntime({ packageRoot, homeDir, inspect = false, nodeMajor = Number(process.versions.node.split('.')[0]) }) {
  if (nodeMajor < 20) return '需要 Node.js 20+ 才能使用宙斯取图'
  const { root, driver } = browserPaths(homeDir)
  if (await hasDriver(driver)) return '就绪（用户目录共用）'
  if (inspect) return '未安装，可运行 install 或 setup'
  let source
  try {
    source = path.dirname(createRequire(path.join(packageRoot, 'package.json')).resolve('playwright-core/package.json'))
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error
    return '可选依赖缺失，请允许安装 optionalDependencies 后重新运行 install 或 setup'
  }
  if (!await hasDriver(source)) throw new Error('取图驱动版本与工作流不匹配，预期 ' + coreVersion)
  await mkdir(root, { recursive: true, mode: 0o700 })
  const staging = await mkdtemp(path.join(root, '.install-'))
  try {
    const stagedDriver = path.join(staging, 'driver')
    await cp(source, stagedDriver, { recursive: true })
    try {
      await rename(stagedDriver, driver)
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code) || !await hasDriver(driver)) throw error
    }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
  return '就绪（用户目录共用）'
}
