/**
 * 给一个需求绑定项目内的上下文 Wiki；后续修复复用原文档，不覆盖已有内容。
 * 文件存在与内容结构可以校验，业务事实、注释意义和代码一致性仍需审核者核对。
 */

import { createHash } from 'node:crypto'
import { lstat, mkdir, open, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'

import { mutateFeature, readFeature, StoreError } from './workspace-store.mjs'

export const WIKI_DRAFT_MARKER = '<!-- requirement-context:draft -->'
const SECTIONS = ['需求目标', '已确认的业务规则', '技术实现', '重要决策', '待确认问题', '信息依据']

function safeName(title) {
  const name = String(title || '').replace(/[\\/<>:"|?*\x00-\x1f]/g, '-').replace(/^\.+|\.+$/g, '').trim()
  return (name || '需求').slice(0, 120)
}

function wikiRelative(name) {
  return `.rag-context/${name}.md`
}

function mentionsFeature(text, featureId) {
  const escaped = featureId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[^A-Za-z0-9._-])${escaped}(?![A-Za-z0-9._-])`).test(text)
}

async function wikiFile(projectRoot, relative, createDirectory = false) {
  if (typeof relative !== 'string' || !/^\.rag-context\/[^/\\]+\.md$/.test(relative) || relative.includes('\0')) {
    throw new StoreError('INVALID_CONTEXT_WIKI', 'Wiki must be a Markdown file directly inside .rag-context')
  }
  const root = await realpath(projectRoot)
  const dir = path.join(root, '.rag-context')
  if (createDirectory) await mkdir(dir, { recursive: true })
  let realDir
  try { realDir = await realpath(dir) } catch (error) {
    if (error.code === 'ENOENT') throw new StoreError('CONTEXT_WIKI_MISSING', 'The .rag-context directory is missing')
    throw error
  }
  if (realDir !== dir) throw new StoreError('INVALID_CONTEXT_WIKI', '.rag-context must not point outside the project')
  const absolute = path.join(root, relative)
  try {
    const info = await lstat(absolute)
    if (!info.isFile()) throw new StoreError('INVALID_CONTEXT_WIKI', `${relative} must be a regular file`)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  return absolute
}

async function readOptional(file) {
  try { return await readFile(file, 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function sectionBody(text, section) {
  const expression = new RegExp(`^##\\s*(?:\\d+\\.\\s*)?${section}\\s*$`, 'm')
  const match = expression.exec(text)
  return match ? text.slice(match.index + match[0].length).split(/^##\s/m, 1)[0].trim() : null
}

/** 创建时只写草稿，已存在的 Wiki 必须能关联原需求，绝不覆盖。 */
export async function createContextWiki(projectRoot, { title, featureId, featurePath, binding, adoptExisting = false }) {
  const name = safeName(title)
  let relative = binding?.path || wikiRelative(name)
  let absolute = await wikiFile(projectRoot, relative, true)
  let existing = await readOptional(absolute)

  if (!binding && adoptExisting) {
    const alternative = wikiRelative(`${name}-${featureId}`)
    const alternativeText = await readOptional(await wikiFile(projectRoot, alternative, true))
    const candidates = [[relative, existing], [alternative, alternativeText]].filter(([, text]) => text !== null)
    const matches = candidates.filter(([, text]) => mentionsFeature(text, featureId))
    if (matches.length === 1) return { path: matches[0][0], rootFeatureId: featureId }
    if (candidates.length) throw new StoreError('CONTEXT_WIKI_AMBIGUOUS', `Cannot uniquely associate a Wiki with ${featureId}; inspect existing files before linking`)
  }

  if (!binding && existing !== null) {
    relative = wikiRelative(`${name}-${featureId}`)
    absolute = await wikiFile(projectRoot, relative, true)
    existing = await readOptional(absolute)
  }

  if (existing !== null) {
    if (!binding) throw new StoreError('CONTEXT_WIKI_EXISTS', `${relative} already exists`)
    return { path: relative, rootFeatureId: binding.rootFeatureId || featureId }
  }
  if (binding) throw new StoreError('CONTEXT_WIKI_MISSING', `Restore the previously bound Wiki: ${relative}`)

  const template = await readFile(path.join(projectRoot, '.ai-dev/templates/requirement-context.md'), 'utf8')
  const content = template
    .replace('<具体需求名称>', String(title || '').replace(/[\r\n]/g, ' '))
    .replace('<实际需求 ID>', featureId)
    .replace('<项目相对 feature 路径>', featurePath)
    .replace('<实际阶段；不等于审核通过>', '需求分析中')
    .replace('<实际时间与此次更新范围>', '待根据已确认资料填写')
  const handle = await open(absolute, 'wx')
  try { await handle.writeFile(`${WIKI_DRAFT_MARKER}\n${content}`) } finally { await handle.close() }
  return { path: relative, rootFeatureId: featureId }
}

/** 为升级前仍在执行的需求补绑定；已完成需求只能通过关联的新需求维护。 */
export async function ensureContextWiki(featureDir, options = {}) {
  const status = await readFeature(featureDir)
  if (status.state === 'COMPLETE') throw new StoreError('COMPLETE_IS_HISTORY', 'Create a linked follow-up feature instead')
  if (status.contextWiki?.path) {
    if (options.wikiPath && options.wikiPath !== status.contextWiki.path) throw new StoreError('INVALID_CONTEXT_WIKI', 'This feature is already bound to a different Wiki')
    const absolute = await wikiFile(status.project.root, status.contextWiki.path)
    if (await readOptional(absolute) === null) throw new StoreError('CONTEXT_WIKI_MISSING', `Restore ${status.contextWiki.path}`)
    return status
  }
  let source = status
  let sourceDir = featureDir
  if (status.followUpOf?.featureId) {
    const parentId = status.followUpOf.featureId
    if (!/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(parentId)) throw new StoreError('INVALID_FOLLOW_UP', 'Invalid parent feature ID')
    sourceDir = path.join(status.project.root, '.ai-dev/features', parentId)
    source = await readFeature(sourceDir)
    if (source.id !== parentId || source.state !== 'COMPLETE' || !source.project?.root || await realpath(source.project.root) !== await realpath(status.project.root)) {
      throw new StoreError('INVALID_FOLLOW_UP', 'The parent feature must be completed in the same project')
    }
    if (options.wikiPath && source.contextWiki?.path && options.wikiPath !== source.contextWiki.path) {
      throw new StoreError('INVALID_CONTEXT_WIKI', 'The parent feature is already bound to a different Wiki')
    }
  }
  const contextWiki = await createContextWiki(status.project.root, {
    title: source.title,
    featureId: source.id,
    featurePath: path.relative(status.project.root, sourceDir).split(path.sep).join('/'),
    binding: source.contextWiki || (options.wikiPath ? { path: options.wikiPath, rootFeatureId: source.id } : null),
    adoptExisting: true,
  })
  return mutateFeature(featureDir, {
    expectedVersion: status.control.version,
    event: { type: 'context-wiki.bind', actor: 'workflow', data: { path: contextWiki.path } },
  }, (draft) => { draft.contextWiki = contextWiki })
}

/** 结构检查不能证明 Wiki 内容或注释语义正确。 */
export async function inspectContextWiki(status) {
  if (!status.contextWiki?.path) throw new StoreError('CONTEXT_WIKI_NOT_BOUND', 'Run context-wiki ensure for this feature')
  const relative = status.contextWiki.path
  const absolute = await wikiFile(status.project.root, relative)
  const text = await readOptional(absolute)
  if (text === null) throw new StoreError('CONTEXT_WIKI_MISSING', `Wiki is missing: ${relative}`)
  if (text.includes(WIKI_DRAFT_MARKER)) throw new StoreError('CONTEXT_WIKI_DRAFT', `Fill and review the Wiki before removing its draft marker: ${relative}`)
  if (!mentionsFeature(text, status.id)) throw new StoreError('CONTEXT_WIKI_UNLINKED', `Wiki must identify this feature: ${status.id}`)
  const rootFeatureId = status.contextWiki.rootFeatureId
  if (rootFeatureId && !mentionsFeature(text, rootFeatureId)) throw new StoreError('CONTEXT_WIKI_UNLINKED', `Wiki must retain its original feature ID: ${rootFeatureId}`)
  const template = await readFile(path.join(status.project.root, '.ai-dev/templates/requirement-context.md'), 'utf8')
  for (const section of SECTIONS) {
    const body = sectionBody(text, section)
    if (!body || body === sectionBody(template, section)) {
      throw new StoreError('CONTEXT_WIKI_INCOMPLETE', `Wiki section is missing, empty or still a template: ${section}`)
    }
  }
  return { path: relative, sha256: createHash('sha256').update(text).digest('hex') }
}
