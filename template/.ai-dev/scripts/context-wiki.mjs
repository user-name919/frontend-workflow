#!/usr/bin/env node

/** 为旧的进行中需求补 Wiki 绑定，或检查 Wiki 是否已填写到可交审的结构。 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ensureContextWiki, inspectContextWiki } from './lib/context-wiki.mjs'
import { readFeature, StoreError } from './lib/workspace-store.mjs'

export async function contextWikiCommand(featureDir, action, options = {}) {
  if (!featureDir || !['ensure', 'check'].includes(action)) {
    throw new StoreError('INVALID_REQUEST', 'Usage: context-wiki.mjs <feature-dir> <ensure|check>')
  }
  const resolved = path.resolve(featureDir)
  if (action === 'check' && options.wikiPath) throw new StoreError('INVALID_REQUEST', '--wiki is only used with ensure')
  const status = action === 'ensure' ? await ensureContextWiki(resolved, options) : await readFeature(resolved)
  if (action === 'check') return { ok: true, wiki: await inspectContextWiki(status) }
  return { ok: true, wiki: status.contextWiki, controlVersion: status.control.version }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const extra = process.argv.slice(4)
    if (extra.length && (extra.length !== 2 || extra[0] !== '--wiki' || !extra[1])) throw new StoreError('INVALID_REQUEST', 'Use --wiki <project-relative-path> with ensure')
    console.log(JSON.stringify(await contextWikiCommand(process.argv[2], process.argv[3], { wikiPath: extra[1] }), null, 2))
  } catch (error) {
    console.error(JSON.stringify({ ok: false, code: error.code || 'ERROR', message: error.message }, null, 2))
    process.exitCode = 1
  }
}
