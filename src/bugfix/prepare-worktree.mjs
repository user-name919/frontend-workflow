#!/usr/bin/env node
// 运行 node prepare-worktree.mjs <product-id> <repo-name>，标准输出为工作树路径。
import { loadConfig, resolveHome } from './config.mjs'
import { prepareWorktree } from './worktree.mjs'

const [, , productId, name] = process.argv
try {
  const home = resolveHome()
  const config = await loadConfig(home)
  const repo = (config.products[productId] || []).find(candidate => candidate.name === name)
  if (!repo) throw new Error(`Repository ${name} is not configured for product ${productId}`)
  const worktree = await prepareWorktree(home, repo)
  console.log(JSON.stringify(worktree))
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
