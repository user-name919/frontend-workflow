const $ = id => document.getElementById(id)
const launchToken = location.hash.slice(1)
if (/^[a-f0-9]{64}$/.test(launchToken)) {
  sessionStorage.setItem('dashboard-token', launchToken)
  history.replaceState(null, '', location.pathname)
}
const token = sessionStorage.getItem('dashboard-token')
const labels = { IN_PROGRESS: '处理中', QUEUED: '排队中', NEEDS_INFO: '证据不足', FAILED: '失败', MANUAL: '转人工', FIXED: '已修复', NOT_FRONTEND: '非前端问题', IGNORED: '已忽略' }
const retryable = ['FAILED', 'NEEDS_INFO', 'MANUAL', 'FIXED', 'NOT_FRONTEND']
const filters = {
  all: Object.keys(labels),
  active: ['IN_PROGRESS', 'QUEUED'],
  attention: ['NEEDS_INFO', 'FAILED', 'MANUAL'],
  fixed: ['FIXED']
}
let snapshot, selected, detailKey, repoBug, hintBug, connected, applyTarget
let refreshing = false
let filter = 'all'
let repoFormVersion = 0

async function api(url, body) {
  const options = { headers: { 'x-dashboard-token': token || '' } }
  if (body !== undefined) {
    options.method = 'POST'
    options.headers['content-type'] = 'application/json'
    options.body = JSON.stringify(body)
  }
  const response = await fetch(url, options)
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result
}

function node(tag, text, className) {
  const element = document.createElement(tag)
  if (text !== undefined) element.textContent = text
  if (className) element.className = className
  return element
}

function icon(name) {
  const namespace = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(namespace, 'svg')
  const use = document.createElementNS(namespace, 'use')
  use.setAttribute('href', '#i-' + name)
  svg.setAttribute('aria-hidden', 'true')
  svg.append(use)
  return svg
}

function badge(status) {
  const element = node('span', labels[status] || status, 'badge')
  element.dataset.status = status
  return element
}

function emptyState(symbol, message) {
  const empty = node('div', undefined, 'empty')
  const mark = node('span', undefined, 'empty-icon')
  mark.append(icon(symbol))
  empty.append(mark, node('p', message))
  return empty
}

function notice(message, error = false) {
  $('notice').textContent = message
  $('notice').className = error ? 'error' : ''
  $('notice').hidden = false
}

function action(label, handler, symbol, appearance) {
  const button = node('button', undefined, appearance)
  button.type = 'button'
  if (symbol) button.append(icon(symbol))
  button.append(label)
  button.addEventListener('click', async () => {
    button.disabled = true
    try { await handler() } catch (error) { notice(error.message, true) }
    finally { button.disabled = false }
  })
  return button
}

function time(value) {
  return new Date(value).toLocaleTimeString('zh-CN', { hour12: false })
}

function renderOverview() {
  const { paused, activity, querying, registered, configured, poll, interval } = snapshot
  $('mode').textContent = paused ? (activity || querying ? '暂停中' : '已暂停') : registered ? '定时运行中' : '未登记定时任务'
  const current = activity ? activity.phase === 'notify' ? '发送通知' : '修复 BUG-' + activity.bugId : ''
  $('mode-note').textContent = paused ? '暂停领取任务' : registered ? '本机定时任务' : '可手动查询'
  $('activity').textContent = current || (querying ? '查询 Bug' : '空闲')
  const queued = snapshot.bugs.filter(item => item.status === 'QUEUED').length
  $('activity-note').textContent = current && querying ? '同时查询 Bug' : queued ? queued + ' 条排队中' : '暂无排队任务'
  $('last').textContent = poll?.finishedAt ? time(poll.finishedAt) : '—'
  $('last-note').textContent = poll?.finishedAt
    ? poll.state === 'ok' ? '查询成功 · 新增 ' + (poll.added?.length || 0) + ' 条' : '查询失败'
    : '暂无结果'
  $('last-note').title = poll?.error || ''
  $('last-note').dataset.result = poll?.state || ''
  const scheduled = poll?.scheduledAt ? Date.parse(poll.scheduledAt) + interval * 60_000 : null
  $('next').textContent = !paused && registered && scheduled > Date.now() ? '约 ' + time(scheduled) : '—'
  $('next-note').textContent = paused ? '定时轮询已暂停' : registered ? '每 ' + interval + ' 分钟轮询' : '定时任务未登记'
  $('poll').disabled = !connected || !configured || querying
  $('pause').disabled = !connected
  $('repo').disabled = !connected
  $('pause-label').textContent = paused ? '恢复自愈' : '暂停自愈'
  $('pause-icon').setAttribute('href', paused ? '#i-play' : '#i-pause')
}

let listKey
function renderList() {
  const stages = Object.keys(labels)
  const query = $('search').value.trim().toLowerCase()
  const bugs = snapshot.bugs.filter(bug => {
    if (filter !== 'all' && !filters[filter].includes(bug.status)) return false
    return !query || ['bug-' + bug.id, bug.title, bug.repo].some(value => String(value ?? '').toLowerCase().includes(query))
  }).sort((a, b) => stages.indexOf(a.status) - stages.indexOf(b.status) || a.id - b.id)
  // 选中项从过滤结果消失时，详情切换到当前可见的第一条。
  if (!bugs.some(bug => bug.id === selected)) selected = bugs[0]?.id
  const key = JSON.stringify([selected, snapshot.configured, snapshot.bugs.length, filter, query, bugs.map(({ id, title, status, repo }) => [id, title, status, repo])])
  if (listKey === key) return
  listKey = key
  const list = $('list')
  $('count').textContent = bugs.length === snapshot.bugs.length ? bugs.length + ' 条' : bugs.length + ' / ' + snapshot.bugs.length + ' 条'
  list.replaceChildren()
  if (!bugs.length) {
    const message = snapshot.bugs.length ? '没有匹配的 Bug' : snapshot.configured ? '暂无 Bug' : '请先配置查询工号'
    list.append(emptyState('inbox', message))
  }
  for (const bug of bugs) {
    const button = node('button', undefined, 'row')
    button.setAttribute('aria-current', String(selected === bug.id))
    const text = node('span', undefined, 'row-text')
    text.append(node('span', bug.title, 'row-title'), node('span', 'BUG-' + bug.id + (bug.repo ? ' · ' + bug.repo : ''), 'code'))
    button.append(text, badge(bug.status), icon('chevron'))
    button.addEventListener('click', () => {
      selected = bug.id
      renderList()
      renderDetail()
      $('list').querySelector('[aria-current="true"]')?.focus({ preventScroll: true })
      if (matchMedia('(max-width: 650px)').matches) $('detail-panel').scrollIntoView({ block: 'start' })
    })
    list.append(button)
  }
}

async function renderDetail() {
  const bug = snapshot.bugs.find(item => item.id === selected)
  if (!bug) {
    if (detailKey !== 'empty') $('detail').replaceChildren(emptyState('file', '选择一个 Bug 查看详情'))
    detailKey = 'empty'
    return
  }
  const busy = snapshot.activity?.bugId === bug.id || bug.status === 'IN_PROGRESS'
  const hasRepo = Boolean(snapshot.products[String(bug.productId)]?.length)
  const key = JSON.stringify([bug, busy, hasRepo, connected])
  // 保留焦点和报告滚动位置。只有当前 Bug 的信息变化才重画详情。
  if (key === detailKey) return
  detailKey = key
  const detail = $('detail')
  const heading = node('div', undefined, 'detail-heading')
  heading.append(node('span', 'BUG-' + bug.id, 'code'), badge(bug.status))
  detail.replaceChildren(heading, node('h2', bug.title))
  const facts = node('dl', undefined, 'facts')
  for (const [label, value] of Object.entries({
    仓库: bug.repo, 产品: bug.productId, 处理轮次: bug.rounds,
    验证证据: bug.evidenceLevel ? '第 ' + bug.evidenceLevel + ' 级' : null,
    知音楼: bug.notified === true ? '已发送' : bug.notified === false ? '未发送' : null,
    修复提交: bug.commit
  })) {
    if (value == null && ['知音楼', '修复提交'].includes(label)) continue
    const group = node('div', undefined, label === '修复提交' ? 'full' : '')
    group.append(node('dt', label), node('dd', value ?? '—', label === '修复提交' ? 'code' : ''))
    facts.append(group)
  }
  detail.append(facts)
  if (bug.summary) detail.append(node('p', bug.summary, 'detail-copy'))
  if (bug.lastError) detail.append(node('p', bug.lastError, 'detail-copy error'))
  const actions = node('div', undefined, 'actions detail-actions')
  if (connected && !busy) {
    if (bug.status === 'IGNORED') {
      actions.append(action('撤销忽略', () => bugAction(bug.id, 'unignore'), 'rotate'))
    } else {
      if (retryable.includes(bug.status)) {
        actions.append(action('补充信息后重试', () => {
          hintBug = bug.id
          $('hint-form').reset()
          $('hint-error').textContent = ''
          $('hint-dialog').showModal()
        }, 'file', bug.status === 'NEEDS_INFO' ? 'primary' : undefined))
        actions.append(action('重试', () => bugAction(bug.id, 'retry'), 'rotate'))
      }
      if (!hasRepo) actions.append(action('登记仓库', () => openRepo(bug), 'folder'))
      actions.append(action('忽略', () => bugAction(bug.id, 'ignore'), 'ban', 'quiet'))
      if (bug.status === 'FIXED' && bug.commit) {
        actions.prepend(action('应用修复提交', () => openApply(bug.id), 'git', 'primary'), action('查看改动', () => openDiff(bug.id), 'code'))
      }
    }
  }
  if (actions.childElementCount) detail.append(actions)
  if (bug.application) renderApplication(detail, bug.application)
  const report = node('pre', '读取报告中…')
  const reportSection = node('section', undefined, 'report')
  const reportTitle = node('h3')
  reportTitle.append(icon('file'), '修复报告')
  reportSection.append(reportTitle, report)
  detail.append(reportSection)
  try {
    const data = await api('/api/bugs/' + bug.id)
    report.textContent = data.report || '暂无报告'
  } catch (error) { report.textContent = error.message }
}

function renderApplication(detail, result) {
  const section = node('section', undefined, 'application')
  const states = { applying: '应用中', applied: '已应用', failed: '应用失败', conflict: '应用冲突' }
  const heading = node('h3')
  heading.append(icon(result.status === 'conflict' ? 'alert' : 'git'), states[result.status] + ' · ' + result.branch)
  section.append(heading)
  if (result.newCommit) section.append(node('p', result.newCommit, 'code'))
  if (result.rolledBack) section.append(node('p', '已撤销本次应用，目标分支保持原状'))
  if (result.error) section.append(node('p', result.error, 'error'))
  if (result.files?.length) {
    const list = node('ul')
    for (const file of result.files) list.append(node('li', file, 'code'))
    section.append(list)
  }
  if (result.analysisStatus === 'pending') section.append(node('p', '正在分析冲突…', 'muted'))
  if (result.analysis) section.append(node('h3', '冲突分析'), node('pre', result.analysis))
  detail.append(section)
}

async function refresh() {
  if (refreshing) return
  refreshing = true
  try {
    snapshot = await api('/api/state')
    connected = true
    $('connection').dataset.state = 'online'
    $('connection').textContent = '已连接 · ' + time(Date.now())
  } catch (error) {
    connected = false
    $('connection').dataset.state = 'offline'
    $('connection').textContent = snapshot ? '连接已断开 · 上次更新 ' + time(lastUpdate) : error.message
  } finally { refreshing = false }
  if (!snapshot) return
  if (connected) lastUpdate = Date.now()
  renderOverview()
  renderList()
  renderDetail()
}

function renderSelection() {
  if (!snapshot) return
  renderList()
  renderDetail()
}

let lastUpdate
async function perform(url, body) {
  const result = await api(url, body)
  notice(result.message)
  await refresh()
  return result
}

function bugAction(id, name, data = {}) {
  return perform('/api/bugs/' + id + '/' + name, data)
}

function openRepo(bug) {
  repoBug = bug
  repoFormVersion += 1
  const form = $('repo-form')
  form.reset()
  form.elements.product.value = bug?.productId || ''
  updateRepoTarget()
  $('repo-error').textContent = ''
  $('repo-dialog').showModal()
}

function updateRepoTarget() {
  const product = $('repo-product').value
  const source = repoBug && String(repoBug.productId)
  const sameProduct = source === product
  const retry = $('repo-form').elements.retry
  retry.hidden = !sameProduct || !retryable.includes(repoBug.status)
  const mapping = $('repo-mapping')
  mapping.hidden = !/^\d+$/.test(product)
  if (!mapping.hidden) {
    const count = snapshot.products[product]?.length || 0
    const description = count ? '产品 ' + product + ' 已登记 ' + count + ' 个仓库' : '将为产品 ' + product + ' 登记仓库'
    mapping.textContent = source && !sameProduct ? description + '。原 Bug 仍属于产品 ' + source + '。' : description + '。'
  }
}

async function pickRepoFolder() {
  const version = repoFormVersion
  const button = $('repo-pick-folder')
  const label = $('repo-pick-label')
  button.disabled = true
  label.textContent = '选择中…'
  $('repo-error').textContent = ''
  try {
    const { repoPath } = await api('/api/repositories/pick-folder', {})
    if (repoPath && version === repoFormVersion && $('repo-dialog').open) $('repo-path').value = repoPath
  } catch (error) {
    if (version === repoFormVersion && $('repo-dialog').open) $('repo-error').textContent = error.message
  } finally {
    button.disabled = false
    label.textContent = '选择文件夹'
  }
}

async function openApply(id) {
  const target = await api('/api/bugs/' + id + '/apply')
  applyTarget = { id, target }
  $('apply-target').textContent = target.repoPath + ' · ' + (target.branch || '游离 HEAD')
  $('apply-summary').textContent = target.commit + '\n\n' + target.summary
  $('confirm-apply').hidden = Boolean(target.blocked)
  $('apply-error').textContent = target.blocked || ''
  $('apply-dialog').showModal()
}

async function openDiff(id) {
  const { diff } = await api('/api/bugs/' + id + '/diff')
  $('fix-diff').textContent = diff
  $('diff-dialog').showModal()
}

function onSubmit(form, errorId, handler) {
  form.addEventListener('submit', async event => {
    event.preventDefault()
    const buttons = Array.from(form.querySelectorAll('button:not(:disabled)'))
    const dialog = form.closest('dialog')
    $(errorId).textContent = ''
    buttons.forEach(button => { button.disabled = true })
    try {
      await handler(Object.fromEntries(new FormData(form)), event.submitter)
      dialog.close()
    } catch (error) { $(errorId).textContent = error.message }
    finally { buttons.forEach(button => { button.disabled = false }) }
  })
}

$('repo').addEventListener('click', () => openRepo())
$('repo-product').addEventListener('input', updateRepoTarget)
$('repo-pick-folder').addEventListener('click', pickRepoFolder)
$('pause').addEventListener('click', () => perform('/api/pause', { paused: !snapshot.paused }).catch(error => notice(error.message, true)))
$('poll').addEventListener('click', () => perform('/api/poll', {}).catch(error => notice(error.message, true)))
$('search').addEventListener('input', renderSelection)
$('filters').addEventListener('click', event => {
  const button = event.target.closest('button[data-filter]')
  if (!button) return
  filter = button.dataset.filter
  for (const tab of $('filters').querySelectorAll('button')) tab.setAttribute('aria-pressed', String(tab === button))
  renderSelection()
})
document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()))
onSubmit($('repo-form'), 'repo-error', async (form, button) => {
  await perform('/api/repositories', form)
  if (button?.name === 'retry' && repoBug && String(repoBug.productId) === form.product) await bugAction(repoBug.id, 'retry')
})
onSubmit($('hint-form'), 'hint-error', ({ hint }) => bugAction(hintBug, 'retry', { hint }))
onSubmit($('apply-form'), 'apply-error', () => bugAction(applyTarget.id, 'apply', applyTarget.target))
if (location.protocol === 'file:') {
  $('connection').dataset.state = 'offline'
  $('connection').textContent = '本机服务未连接'
  $('list').append(emptyState('monitor', '通过 bugfix showWeb 打开本机面板'))
} else {
  refresh()
  setInterval(refresh, 2000)
}
