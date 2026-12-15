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
function renderList(resetMissing = false) {
  const stages = Object.keys(labels)
  const query = $('search').value.trim().toLowerCase()
  const bugs = snapshot.bugs.filter(bug => {
    if (filter !== 'all' && !filters[filter].includes(bug.status)) return false
    return !query || ['bug-' + bug.id, bug.title, bug.repo].some(value => String(value ?? '').toLowerCase().includes(query))
  }).sort((a, b) => stages.indexOf(a.status) - stages.indexOf(b.status) || a.id - b.id)
  // 实时刷新可能让已完成的 Bug 离开「待处理」列表，继续保留正在看的详情。
  if (!snapshot.bugs.some(bug => bug.id === selected) ||
      (resetMissing && !bugs.some(bug => bug.id === selected))) selected = bugs[0]?.id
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
      refreshInspection()
      $('list').querySelector('[aria-current="true"]')?.focus({ preventScroll: true })
      if (matchMedia('(max-width: 650px)').matches) $('detail-panel').scrollIntoView({ block: 'start' })
    })
    list.append(button)
  }
}

function renderDetail() {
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
    仓库: bug.repo, 产品: bug.productId, 已完成轮次: bug.rounds,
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
  if (bug.application && bug.application.status !== 'conflict') renderApplication(detail, bug.application)
}

function renderApplication(detail, result) {
  const section = node('section', undefined, 'application')
  const states = { applying: '应用中', applied: '已应用', failed: '应用失败', conflict: '应用冲突' }
  const heading = node('h3')
  heading.append(icon(result.status === 'conflict' ? 'alert' : 'git'), states[result.status] + ' · ' + result.branch)
  section.append(heading)
  if (result.newCommit) section.append(node('p', result.newCommit, 'code'))
  if (result.rolledBack) section.append(node('p', '已撤销本次应用，目标分支保持原状'))
  if (result.targetUntouched) {
    const sources = { branch: '修复与目标分支冲突', index: '修复与暂存改动冲突', worktree: '修复与未暂存改动冲突' }
    section.append(node('p', (sources[result.conflictSource] || '临时工作区检测到冲突') + '。目标分支和本地文件保持原状。'))
  }
  if (result.error) section.append(node('p', result.error, 'error'))
  if (result.files?.length) {
    const list = node('ul')
    for (const file of result.files) list.append(node('li', file, 'code'))
    section.append(list)
  }
  if (result.analysisStatus === 'pending') section.append(node('p', '正在分析冲突…', 'muted'))
  if (result.analysisStatus === 'unavailable') section.append(node('p', '暂未获得分析结果', 'muted'))
  if (result.analysis) section.append(node('h3', '冲突分析'), node('pre', result.analysis))
  detail.append(section)
}

const runStates = { running: '执行中', finished: '已结束', interrupted: '已中断', legacy: '历史记录' }
const imageStates = { ready: '截图已读取', login_required: '宙斯截图需要重新登录', unavailable: '截图工具不可用', incomplete: '截图读取不完整' }
let inspection

function runLabel(run) {
  if (run.mode === 'legacy') return run.round ? '第 ' + run.round + ' 轮 · 历史报告' : '旧版执行记录'
  return '第 ' + run.round + ' 轮 · ' + (run.mode === 'notify' ? '补发通知' : '修复') + ' · ' + time(run.startedAt)
}

function setOptions(select, options, value) {
  const key = JSON.stringify(options)
  if (key !== select.dataset.options) {
    select.dataset.options = key
    select.replaceChildren(...options.map(([id, label]) => new Option(label, id)))
  }
  select.value = value ?? ''
}

function showRunTab(state, tab) {
  state.tab = tab
  for (const button of $('run-tabs').querySelectorAll('[role="tab"]')) {
    const active = button.dataset.view === tab
    button.tabIndex = active ? 0 : -1
    button.setAttribute('aria-selected', String(active))
    $('run-' + button.dataset.view).hidden = !active
  }
  drawRunView(state)
}

async function refreshInspection() {
  const bug = snapshot.bugs.find(item => item.id === selected)
  $('run-inspector').hidden = !bug
  if (!bug) {
    inspection = null
    return
  }
  if (inspection?.id !== bug.id) {
    inspection = { id: bug.id, bug, runs: [], tab: 'progress', log: {}, loaded: false }
    $('tab-conflict').hidden = bug.application?.status !== 'conflict'
    showRunTab(inspection, bug.status === 'IN_PROGRESS' || bug.status === 'QUEUED' ? 'progress' : 'result')
  }
  const state = inspection
  state.bug = bug
  $('tab-conflict').hidden = bug.application?.status !== 'conflict'
  if (state.tab === 'conflict' && $('tab-conflict').hidden) showRunTab(state, 'progress')
  else if (state.tab === 'conflict') drawRunView(state)
  if (state.listing || !connected) return
  state.listing = true
  try {
    const { runs } = await api('/api/bugs/' + bug.id + '/runs')
    if (state !== inspection) return
    state.loaded = true
    state.runs = runs
    const active = runs.find(run => run.state === 'running')
    const latestFix = runs.find(run => run.mode === 'fix')
    // 默认跟随当前执行。用户手动选过轮次后，持续留在选中的记录上。
    if (!runs.some(run => run.id === state.runId)) {
      state.pinned = false
      state.runId = (state.tab === 'result' ? latestFix : active)?.id || latestFix?.id || runs[0]?.id
    } else if (!state.pinned && state.tab !== 'result' && active) state.runId = active.id
    drawRunView(state)
  } catch (error) {
    if (state === inspection) setRunError(error.message)
  } finally { state.listing = false }
}

function setRunError(message = '') {
  $('run-error').textContent = message
  $('run-error').hidden = !message
}

function describeEvent(event, run) {
  const agent = String(event.agent || '')
  switch (event.step) {
    case 'started': return [run.mode === 'notify' ? '开始补发通知' : '领取修复任务']
    case 'images_started': return ['正在读取宙斯截图']
    case 'images_finished': return [imageStates[event.status] || '已检查截图',
      event.status === 'ready' ? '找到 ' + event.count + ' 张截图' : event.message, event.status !== 'ready' ? 'warning' : '']
    case 'agent_skipped': return [agent + ' 不可用', '未找到可执行程序', 'warning']
    case 'agent_started': return [(event.attempt > 1 ? '切换至 ' : '启动 ') + agent, '第 ' + event.attempt + ' 次尝试']
    case 'checking_result': return ['校验 ' + agent + ' 的结果']
    case 'agent_finished': return [event.message ? agent + ' 尝试未通过' : agent + ' 结果已通过校验',
      event.message, event.message ? 'warning' : '']
    default: return [event.step]
  }
}

function resultLabel(run, data) {
  if (run.state === 'interrupted') return '执行中断'
  if (run.mode === 'notify') return data.result?.notified ? '通知已发送' : '通知未发送'
  return labels[data.result?.status] || '处理已结束'
}

function drawRunProgress(run, data) {
  const panel = $('run-progress')
  if (run.mode === 'legacy') {
    panel.replaceChildren(emptyState('activity', '旧版记录没有分步进度'))
    return
  }
  const steps = data.events.map(event => {
    const [title, notes, tone] = describeEvent(event, run)
    return [title, notes, tone, event.at]
  })
  if (run.state !== 'running') steps.push([resultLabel(run, data), data.error || data.result?.lastError,
    run.state === 'interrupted' ? 'warning' : '', run.finishedAt])
  steps.reverse()
  const latest = steps.shift() || ['正在准备执行']
  const current = node('div', undefined, 'run-current')
  current.dataset.state = run.state
  current.dataset.tone = latest[2] || ''
  const mark = node('span', undefined, 'run-mark')
  mark.append(icon(latest[2] ? 'alert' : 'activity'))
  const caption = node('div')
  caption.append(node('strong', latest[0]))
  if (latest[1]) caption.append(node('p', latest[1]))
  current.append(mark, caption, node('span', latest[3] ? time(latest[3]) : '', 'run-time'))
  const timeline = node('ol', undefined, 'run-timeline')
  for (const [title, notes, tone, at] of steps) {
    const row = node('li')
    row.dataset.tone = tone || ''
    const description = node('div')
    description.append(node('strong', title))
    if (notes) description.append(node('p', notes))
    row.append(description, node('span', at ? time(at) : '', 'run-time'))
    timeline.append(row)
  }
  panel.replaceChildren(current)
  if (steps.length) panel.append(timeline)
}

function drawRunResult(state, run, data) {
  const panel = $('run-result')
  panel.replaceChildren()
  if (run.state === 'running') {
    panel.append(emptyState('file', '本轮结果尚未生成'))
    return
  }
  const result = data.result || (run.id === 'legacy' && !state.runs.some(item => item.mode === 'fix') ? state.bug : null)
  if (result?.status) panel.append(badge(result.status))
  if (result?.summary) panel.append(node('p', result.summary, 'result-summary'))
  if (result?.lastError || data.error) panel.append(node('p', result?.lastError || data.error, 'result-summary error'))
  if (run.state === 'interrupted' && !data.error) panel.append(node('p', '本轮中断，未生成结果', 'result-summary error'))
  const facts = node('dl', undefined, 'result-facts')
  for (const [name, value] of [
    ['执行 Agent', result?.agent], ['仓库', result?.repo],
    ['验证证据', result?.evidenceLevel ? '第 ' + result.evidenceLevel + ' 级' : null],
    ['修复提交', result?.commit], ['知音楼', result?.notified == null ? null : result.notified ? '已发送' : '未发送']
  ]) {
    if (!value) continue
    const fact = node('div')
    fact.append(node('dt', name), node('dd', value, name === '修复提交' ? 'code' : ''))
    facts.append(fact)
  }
  if (facts.childElementCount) panel.append(facts)
  if (data.report) {
    const report = node('div', undefined, 'run-report')
    report.append(node('h3', '修复报告'), node('pre', data.report))
    panel.append(report)
  } else if (run.mode !== 'notify' && run.state !== 'interrupted') {
    panel.append(emptyState('file', '暂无修复报告'))
  }
}

function setLogFollow(log, follow) {
  log.follow = follow
  $('log-follow').setAttribute('aria-pressed', String(follow))
  if (follow) $('log-text').scrollTop = $('log-text').scrollHeight
}

async function drawRunLog(state, view, run, data) {
  const attempts = data.attempts
  $('log-console').hidden = !attempts.length
  if (!attempts.length) {
    $('log-placeholder').replaceChildren(emptyState('terminal', run.state === 'running' ? '等待 Agent 启动' : '本次执行没有 Agent 日志'))
    return true
  }
  $('log-placeholder').replaceChildren()
  const log = state.log
  const attempt = log.pinned && attempts.find(item => item.attempt === log.attempt) || attempts.at(-1)
  setOptions($('log-attempt'), attempts.map(item => [item.attempt, run.mode === 'legacy'
    ? item.agent : '尝试 ' + item.attempt + ' · ' + item.agent]), attempt.attempt)
  if (log.attempt !== attempt.attempt || log.loadedAttempt !== attempt.attempt) {
    Object.assign(log, { attempt: attempt.attempt, loadedAttempt: attempt.attempt, cursor: null, text: '', omitted: false })
    $('log-text').textContent = '读取日志中…'
    $('log-omitted').hidden = true
    setLogFollow(log, true)
  }
  const query = new URLSearchParams({ attempt: attempt.attempt })
  if (log.cursor !== null) query.set('cursor', log.cursor)
  const chunk = await api(view.url + '/log?' + query)
  if (state !== inspection || view !== state.view || log !== state.log) return false
  log.cursor = chunk.cursor
  if (chunk.reset) {
    log.text = ''
    log.omitted = false
  }
  if (chunk.text || chunk.reset) {
    log.text += chunk.text
    log.omitted ||= chunk.omitted || log.text.length > 160_000
    log.text = log.text.slice(-160_000)
    // 控制台转义序列作为普通字符过滤，所有日志都以纯文本显示。
    $('log-text').textContent = log.text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '') || '暂无输出'
    $('log-omitted').hidden = !log.omitted
  } else if (!log.text) $('log-text').textContent = run.state === 'running' ? '等待日志输出…' : '暂无输出'
  if (log.follow && (chunk.text || chunk.reset)) $('log-text').scrollTop = $('log-text').scrollHeight
  return !chunk.hasMore
}

async function drawRunView(state) {
  const run = state.runs.find(item => item.id === state.runId)
  const { tab, bug } = state
  const conflict = tab === 'conflict'
  const showToolbar = Boolean(run) && !conflict
  $('run-toolbar').hidden = !showToolbar
  $('run-picker-label').hidden = !showToolbar
  $('run-state').hidden = !showToolbar
  if (showToolbar) {
    setOptions($('run-picker'), state.runs.map(item => [item.id, runLabel(item)]), run.id)
    $('run-state').dataset.state = run.state
    $('run-state').textContent = runStates[run.state]
  }
  const key = JSON.stringify([tab, run?.id, run?.state, conflict ? bug.application : null, state.loaded, !run && bug.status])
  if (state.view?.key !== key) {
    const samePane = state.view?.tab === tab && state.view?.runId === run?.id
    if (state.log.runId !== run?.id) state.log = { runId: run?.id }
    state.view = { key, tab, runId: run?.id, url: '/api/bugs/' + bug.id + '/runs/' + run?.id }
    if (!samePane && tab !== 'log') $('run-' + tab).replaceChildren()
    if (tab === 'log' && !state.log.loadedAttempt) {
      $('log-console').hidden = true
      $('log-placeholder').replaceChildren()
    }
    setRunError()
  }
  const view = state.view
  if (view.done || view.pending) return
  if (conflict) {
    const panel = $('run-conflict')
    panel.replaceChildren()
    if (bug.application) renderApplication(panel, bug.application)
    view.done = true
    return
  }
  if (!run) {
    const message = !state.loaded ? '正在读取执行记录…' : bug.status === 'IN_PROGRESS'
      ? '等待执行进度上报' : bug.status === 'QUEUED' ? '排队中，等待领取' : '暂无执行记录'
    const panel = $(tab === 'log' ? 'log-placeholder' : 'run-' + tab)
    $('log-console').hidden = true
    panel.replaceChildren(emptyState(tab === 'log' ? 'terminal' : 'activity', message))
    view.done = true
    return
  }
  if (!connected) return
  view.pending = true
  try {
    const data = await api(view.url + (tab === 'result' ? '?report=1' : ''))
    // 切换 Bug、轮次或 Tab 时，忽略前一项还未返回的请求。
    if (state !== inspection || view !== state.view) return
    const dataKey = tab === 'log' ? null : JSON.stringify(data)
    if (tab === 'progress' && dataKey !== view.dataKey) drawRunProgress(run, data)
    else if (tab === 'result' && dataKey !== view.dataKey) drawRunResult(state, run, data)
    view.dataKey = dataKey
    const allRead = tab === 'log' ? await drawRunLog(state, view, run, data) : true
    if (state !== inspection || view !== state.view) return
    setRunError()
    view.done = run.state !== 'running' && allRead
  } catch (error) {
    if (state === inspection && view === state.view) setRunError(error.message)
  } finally { view.pending = false }
}

$('run-tabs').addEventListener('click', event => {
  const tab = event.target.closest('[role="tab"]')
  if (tab && inspection) showRunTab(inspection, tab.dataset.view)
})
$('run-tabs').addEventListener('keydown', event => {
  const tabs = Array.from($('run-tabs').querySelectorAll('button:not([hidden])'))
  const index = tabs.indexOf(event.target)
  if (index < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 :
    (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
  tabs[next].focus()
  tabs[next].click()
})
$('run-picker').addEventListener('change', event => {
  inspection.runId = event.target.value
  inspection.pinned = true
  drawRunView(inspection)
})
$('log-attempt').addEventListener('change', event => {
  Object.assign(inspection.log, { attempt: Number(event.target.value), pinned: true })
  inspection.view = null
  drawRunView(inspection)
})
$('log-follow').addEventListener('click', () => setLogFollow(inspection.log, !inspection.log.follow))
$('log-text').addEventListener('scroll', event => {
  if (inspection?.tab !== 'log' || $('log-console').hidden) return
  const output = event.target
  if (inspection.log.follow && output.scrollHeight - output.clientHeight - output.scrollTop > 24) setLogFollow(inspection.log, false)
})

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
  refreshInspection()
}

function renderSelection() {
  if (!snapshot) return
  renderList(true)
  renderDetail()
  refreshInspection()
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
  $('apply-local-changes').hidden = !target.localChanges || Boolean(target.blocked)
  $('apply-local-changes').textContent = target.localChanges
    ? '有 ' + target.localChanges + ' 个本地文件存在改动。确认后会检查能否同时保留这些改动。' : ''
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
