const $ = id => document.getElementById(id)
if (location.hash) sessionStorage.setItem('dashboard-token', location.hash.slice(1))
const token = sessionStorage.getItem('dashboard-token')
if (location.hash) history.replaceState(null, '', location.pathname)
const labels = { IN_PROGRESS: '处理中', QUEUED: '排队中', NEEDS_INFO: '证据不足', FAILED: '失败', MANUAL: '转人工', FIXED: '已修复', NOT_FRONTEND: '非前端问题', IGNORED: '已忽略' }
const retryable = ['FAILED', 'NEEDS_INFO', 'MANUAL', 'FIXED', 'NOT_FRONTEND']
let snapshot, selected, detailKey, repoBug, hintBug, connected, applyTarget
let refreshing = false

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

function notice(message, error = false) {
  $('notice').textContent = message
  $('notice').className = error ? 'error' : ''
  $('notice').hidden = false
}

function action(label, handler) {
  const button = node('button', label)
  button.type = 'button'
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
  $('activity').textContent = [querying ? '查询 Bug' : '', current].filter(Boolean).join(' · ') || '空闲'
  $('last').textContent = poll?.finishedAt ? time(poll.finishedAt) + (poll.state === 'ok' ? ' · 成功' : ' · 失败') : '—'
  $('last').title = poll?.error || ''
  const scheduled = poll?.scheduledAt ? Date.parse(poll.scheduledAt) + interval * 60_000 : null
  $('next').textContent = !paused && registered ? (scheduled && scheduled > Date.now() ? '约 ' + time(scheduled) : '约每 ' + interval + ' 分钟') : '—'
  $('poll').disabled = !connected || !configured || querying
  $('pause').disabled = !connected
  $('repo').disabled = !connected
  $('pause').textContent = paused ? '恢复自愈' : '暂停自愈'
}

let listKey
function renderList() {
  const bugs = [...snapshot.bugs].sort((a, b) => Object.keys(labels).indexOf(a.status) - Object.keys(labels).indexOf(b.status) || a.id - b.id)
  const key = JSON.stringify([selected, snapshot.configured, bugs.map(({ id, title, status }) => [id, title, status])])
  if (listKey === key) return
  listKey = key
  const list = $('list')
  $('count').textContent = bugs.length + ' 条'
  list.replaceChildren()
  if (!bugs.length) list.append(node('p', snapshot.configured ? '暂无 Bug' : '请先配置查询工号', 'muted'))
  for (const bug of bugs) {
    const button = node('button', undefined, 'row')
    button.setAttribute('aria-current', String(selected === bug.id))
    const badge = node('span', labels[bug.status] || bug.status, 'badge')
    badge.dataset.status = bug.status
    button.append(node('span', 'BUG-' + bug.id, 'code'), node('span', bug.title), badge)
    button.addEventListener('click', () => { selected = bug.id; renderList(); renderDetail() })
    list.append(button)
  }
}

async function renderDetail() {
  const bug = snapshot.bugs.find(item => item.id === selected)
  if (!bug) return
  const busy = snapshot.activity?.bugId === bug.id || bug.status === 'IN_PROGRESS'
  const hasRepo = Boolean(snapshot.products[String(bug.productId)]?.length)
  const key = JSON.stringify([bug, busy, hasRepo, connected])
  // 保留焦点和报告滚动位置。只有当前 Bug 的信息变化才重画详情。
  if (key === detailKey) return
  detailKey = key
  const detail = $('detail')
  detail.replaceChildren(node('span', 'BUG-' + bug.id, 'code'), node('h2', bug.title))
  const facts = node('dl')
  for (const [label, value] of Object.entries({
    状态: labels[bug.status], 产品: bug.productId, 仓库: bug.repo, 轮次: bug.rounds,
    验证证据: bug.evidenceLevel ? '第 ' + bug.evidenceLevel + ' 级' : null, 修复提交: bug.commit,
    知音楼: bug.notified === true ? '已发送' : bug.notified === false ? '未发送' : null
  })) {
    const group = node('div')
    group.append(node('dt', label), node('dd', value ?? '—', label === '修复提交' ? 'code' : ''))
    facts.append(group)
  }
  detail.append(facts)
  if (bug.summary) detail.append(node('p', bug.summary))
  if (bug.lastError) detail.append(node('p', bug.lastError, 'error'))
  const actions = node('div', undefined, 'actions')
  if (connected && !busy) {
    if (bug.status === 'IGNORED') {
      actions.append(action('撤销忽略', () => bugAction(bug.id, 'unignore')))
    } else {
      if (retryable.includes(bug.status)) {
        actions.append(action('重试', () => bugAction(bug.id, 'retry')))
        actions.append(action('补充信息后重试', () => {
          hintBug = bug.id
          $('hint-form').reset()
          $('hint-error').textContent = ''
          $('hint-dialog').showModal()
        }))
      }
      if (!hasRepo) actions.append(action('登记仓库', () => openRepo(bug)))
      actions.append(action('忽略', () => bugAction(bug.id, 'ignore')))
      if (bug.status === 'FIXED' && bug.commit) {
        actions.prepend(action('查看改动', () => openDiff(bug.id)), action('应用修复提交', () => openApply(bug.id)))
      }
    }
  }
  detail.append(actions)
  if (bug.application) renderApplication(detail, bug.application)
  const report = node('pre', '读取报告中…')
  detail.append(report)
  try {
    const data = await api('/api/bugs/' + bug.id)
    report.textContent = data.report || '暂无报告'
  } catch (error) { report.textContent = error.message }
}

function renderApplication(detail, result) {
  const section = node('section', undefined, 'application')
  const states = { applying: '应用中', applied: '已应用', failed: '应用失败', conflict: '应用冲突' }
  section.append(node('h3', states[result.status] + ' · ' + result.branch))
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
    $('connection').textContent = '已连接 · ' + time(Date.now())
  } catch (error) {
    connected = false
    $('connection').textContent = snapshot ? '连接已断开 · 上次更新 ' + time(lastUpdate) : error.message
  } finally { refreshing = false }
  if (!snapshot) return
  if (connected) lastUpdate = Date.now()
  renderOverview()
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
  const form = $('repo-form')
  form.reset()
  form.elements.product.value = bug?.productId || ''
  form.elements.retry.hidden = !retryable.includes(bug?.status)
  $('repo-error').textContent = ''
  $('repo-dialog').showModal()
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
    const buttons = Array.from(form.querySelectorAll('button'))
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
$('pause').addEventListener('click', () => perform('/api/pause', { paused: !snapshot.paused }).catch(error => notice(error.message, true)))
$('poll').addEventListener('click', () => perform('/api/poll', {}).catch(error => notice(error.message, true)))
document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()))
onSubmit($('repo-form'), 'repo-error', async (form, button) => {
  await perform('/api/repositories', form)
  if (button?.name === 'retry' && repoBug && String(repoBug.productId) === form.product) await bugAction(repoBug.id, 'retry')
})
onSubmit($('hint-form'), 'hint-error', ({ hint }) => bugAction(hintBug, 'retry', { hint }))
onSubmit($('apply-form'), 'apply-error', () => bugAction(applyTarget.id, 'apply', applyTarget.target))
refresh()
setInterval(refresh, 2000)
