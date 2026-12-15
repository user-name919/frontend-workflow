import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { bugDir, paths, readJson } from './config.mjs'
import { loadLedger } from './ledger.mjs'

export const HUMAN_MARKER = '## 人工备注'
const HUMAN_HINT = '这一节以下的内容由人维护，重新生成时原样保留，AI 处理该仓库的 bug 前会读到。可以在这里纠正上面的错误信息或补充注意事项。'
const STATUS_TEXT = { QUEUED: '排队中', IN_PROGRESS: '处理中', FIXED: '已修复', NEEDS_INFO: '证据不足', NOT_FRONTEND: '非前端问题', FAILED: '处理失败', MANUAL: '转人工', IGNORED: '已忽略' }

export function wikiDir(home) {
  return path.join(home, 'wiki')
}

export function repoWikiFile(home, repoName) {
  return path.join(wikiDir(home), `${repoName}.md`)
}

const cell = value => String(value ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ')
const day = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : ''

function bugRow(home, entry) {
  const evidence = entry.evidenceLevel ? `${entry.evidenceLevel} 级` : ''
  return `| ${entry.id} | ${cell(entry.title)} | ${STATUS_TEXT[entry.status] || entry.status} | ${cell(entry.summary || entry.lastError)} | ${evidence} | ${entry.commit ? `\`${entry.commit.slice(0, 8)}\`` : ''} | ${cell(entry.agent)} | ${day(entry.finishedAt)} | [报告](${path.join(bugDir(home, entry.id), 'report.md')}) |`
}

const BUG_HEADER = '| Bug | 标题 | 结果 | 结论 | 验证证据 | 提交 | Agent | 完成时间 | 详情 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |'

async function humanSection(file) {
  try {
    const current = await readFile(file, 'utf8')
    const index = current.indexOf(HUMAN_MARKER)
    if (index >= 0) return current.slice(index).trimEnd()
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  return `${HUMAN_MARKER}\n\n${HUMAN_HINT}`
}

function notesSection(notes) {
  if (!notes) return '还没有成功验证过，暂无记录。'
  const lines = [
    `- 启动命令：${notes.startCommand ? `\`${notes.startCommand}\`` : '未知'}`,
    `- 端口：${notes.port ?? '未知'}`,
    `- 登录方式：${notes.login || '未知'}`,
    `- 最近更新：${day(notes.updatedAt)}（BUG ${notes.lastBug}）`
  ]
  const pages = Object.entries(notes.pages || {})
  if (pages.length) lines.push('', '| 模块 | 本地页面地址 |', '| --- | --- |', ...pages.map(([name, url]) => `| ${cell(name)} | ${cell(url)} |`))
  if (notes.tips?.length) lines.push('', '经验：', ...notes.tips.map(tip => `- ${tip}`))
  return lines.join('\n')
}

// Regenerates the human-reviewable wiki from the ledger and verification notes.
export async function renderWiki(home, config) {
  const directory = wikiDir(home)
  await mkdir(directory, { recursive: true })
  const entries = Object.values((await loadLedger(home)).bugs).sort((left, right) => right.id - left.id)
  const repos = new Map()
  for (const [productId, list] of Object.entries(config.products || {})) {
    for (const repo of list) repos.set(repo.name, { ...repo, productId })
  }

  for (const repo of repos.values()) {
    const file = repoWikiFile(home, repo.name)
    const notes = await readJson(path.join(paths(home).repoNotes, repo.name, 'verify-notes.json'), null).catch(() => null)
    const bugs = entries.filter(entry => entry.repo === repo.name)
    await writeFile(file, [
      `# ${repo.name}`,
      '',
      `产品 ${repo.productId}；主目录 \`${repo.path}\`；修复基于分支 \`${repo.baseBranch}\`${repo.modules ? `；模块：${repo.modules}` : ''}`,
      '',
      '本页由脚本生成，「人工备注」以上的内容每次处理 bug 后会被覆盖。',
      '',
      '## 如何启动和验证',
      '',
      notesSection(notes),
      '',
      '## 处理过的 bug',
      '',
      bugs.length ? `${BUG_HEADER}\n${bugs.map(entry => bugRow(home, entry)).join('\n')}` : '暂无。',
      '',
      await humanSection(file),
      ''
    ].join('\n'))
  }

  const count = status => entries.filter(entry => entry.status === status).length
  const verified = entries.filter(entry => entry.status === 'FIXED' && entry.evidenceLevel && entry.evidenceLevel <= 2).length
  await writeFile(path.join(directory, 'index.md'), [
    '# Bug 自动修复记录',
    '',
    `共 ${entries.length} 个 bug：已修复 ${count('FIXED')}（其中实际运行验证过 ${verified}），证据不足 ${count('NEEDS_INFO')}，非前端问题 ${count('NOT_FRONTEND')}，处理失败 ${count('FAILED')}，转人工 ${count('MANUAL')}，待处理 ${count('QUEUED') + count('IN_PROGRESS')}。`,
    '',
    '验证证据：1 级为本地页面复现并验证，2 级为其他方式实际运行验证，3 级为仅通过 lint、类型检查和测试，4 级为仅代码推演。',
    '',
    '## 仓库',
    '',
    repos.size ? [...repos.values()].map(repo => `- [${repo.name}](${repo.name}.md)（产品 ${repo.productId}）`).join('\n') : '尚未登记仓库。',
    '',
    '## 全部 bug',
    '',
    entries.length ? `${BUG_HEADER}\n${entries.map(entry => bugRow(home, entry)).join('\n')}` : '暂无。',
    ''
  ].join('\n'))
  return directory
}
