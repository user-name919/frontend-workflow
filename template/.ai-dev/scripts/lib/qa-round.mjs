/**
 * 将测试反馈作为原需求中的修复轮次，保留提测前的记录并等待真实复测。
 * 仅允许关联已确认需求；脚本检查引用和版本，不代替产品判断或测试确认。
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { repositoryArtifacts } from './workspace.mjs'
import { captureVerificationSnapshot, loadAcceptance } from './acceptance.mjs'
import { createContextWiki } from './context-wiki.mjs'
import { readSnapshot, verifySnapshot } from './snapshots.mjs'
import { mutateFeature, readFeature, StoreError } from './workspace-store.mjs'

const text = (value) => typeof value === 'string' && value.trim().length > 0
const unique = (values) => [...new Set(values)]
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

async function archiveIfPresent(source, destination) {
  try { await writeFile(destination, await readFile(source), { flag: 'wx' }) } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

/** 只为已开发完的原需求开启一轮；需求变更或规则冲突应先由人决定。 */
export async function openQaRound(featureDir, input = {}) {
  const resolved = path.resolve(featureDir)
  const { status, intake, delivery } = await loadAcceptance(resolved)
  if (!Number.isInteger(input.expectedVersion) || !text(input.actor)) throw new StoreError('INVALID_REQUEST', 'actor and expectedVersion are required')
  if (status.control.version !== input.expectedVersion) throw new StoreError('VERSION_CONFLICT', 'Reload the feature before opening a QA round')
  if (!['VERIFYING', 'FINAL_REVIEW', 'COMPLETE'].includes(status.state)) throw new StoreError('INVALID_STATE', 'QA repair starts after development tasks are complete')
  if (delivery.schemaVersion !== 2) throw new StoreError('ACCEPTANCE_MIGRATION_REQUIRED', 'QA repair needs the current acceptance plan')

  const tasks = delivery.tasks || []
  if (!tasks.length || tasks.some((task) => status.runtime?.taskResults?.[task.id]?.status !== 'passed')) {
    throw new StoreError('QA_TASKS_NOT_READY', 'Complete the current development tasks before opening a QA repair round')
  }
  if ((status.runtime?.qaRounds || []).some((round) => round.status !== 'passed')) {
    throw new StoreError('QA_ROUND_PENDING', 'Finish or retest the current QA round first; related defects can be grouped in one round')
  }

  const taskIds = Array.isArray(input.taskIds) ? unique(input.taskIds) : []
  if (!taskIds.length || taskIds.some((id) => !text(id) || !tasks.some((task) => task.id === id))) {
    throw new StoreError('INVALID_QA_TASKS', 'Select the original tasks affected by this bugfix')
  }
  const defects = Array.isArray(input.defects) ? input.defects : []
  const included = new Set((intake.requirements || []).filter((item) => item.disposition === 'included').map((item) => item.id))
  const taskRequirements = new Set(tasks.filter((task) => taskIds.includes(task.id)).flatMap((task) => task.requirementIds || []))
  if (!defects.length) throw new StoreError('INVALID_QA_DEFECT', 'At least one testing defect is required')
  for (const defect of defects) {
    if (![defect?.title, defect?.actual, defect?.expected, defect?.sourceRef].every(text)) {
      throw new StoreError('INVALID_QA_DEFECT', 'Each defect needs title, actual result, expected result and real sourceRef')
    }
    const ids = Array.isArray(defect.requirementIds) ? defect.requirementIds : []
    if (!ids.length || ids.some((id) => !included.has(id)) || !ids.some((id) => taskRequirements.has(id))) {
      throw new StoreError('QA_BASIS_REQUIRED', 'Each defect must link to a confirmed, affected requirement; clarify changes or conflicts first')
    }
  }
  if (taskIds.some((taskId) => {
    const task = tasks.find((item) => item.id === taskId)
    return !defects.some((defect) => defect.requirementIds.some((id) => (task.requirementIds || []).includes(id)))
  })) throw new StoreError('QA_BASIS_REQUIRED', 'Every selected task must be linked to a defect')

  const id = input.roundId || `QA-${randomUUID()}`
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(id)) throw new StoreError('INVALID_REQUEST', 'roundId has invalid characters')
  if ((status.runtime?.qaRounds || []).some((round) => round.id === id)) throw new StoreError('QA_ROUND_EXISTS', `QA round already exists: ${id}`)
  const contextWiki = await createContextWiki(status.project.root, {
    title: status.title,
    featureId: status.id,
    featurePath: path.relative(status.project.root, resolved).split(path.sep).join('/'),
    binding: status.contextWiki || (input.wikiPath ? { path: input.wikiPath, rootFeatureId: status.id } : null),
    adoptExisting: true,
  })
  if (input.wikiPath && input.wikiPath !== contextWiki.path) throw new StoreError('INVALID_CONTEXT_WIKI', 'The feature is already bound to a different Wiki')

  const parentDir = path.join(resolved, 'revisions/qa')
  const roundDir = path.join(parentDir, id)
  await mkdir(parentDir, { recursive: true })
  await mkdir(roundDir)
  try {
    // 保存提测前的状态、Wiki 和变更记录，后续修复不会覆盖历史版本。
    await writeFile(path.join(roundDir, 'status-before.json'), `${JSON.stringify(status, null, 2)}\n`, { flag: 'wx' })
    await archiveIfPresent(path.join(status.project.root, contextWiki.path), path.join(roundDir, 'wiki-before.md'))
    await archiveIfPresent(path.join(resolved, 'artifacts/coding-changes/changes.patch'), path.join(roundDir, 'changes-before.patch'))
    await archiveIfPresent(path.join(resolved, 'artifacts/coding-changes/changed-files.json'), path.join(roundDir, 'changed-files-before.json'))
    for (const file of repositoryArtifacts(status)) {
      const dir = path.join(roundDir, 'repositories', file.repositoryId)
      await mkdir(dir, { recursive: true })
      await archiveIfPresent(path.join(resolved, file.path), path.join(dir, path.basename(file.path)))
    }
    await archiveIfPresent(path.join(resolved, 'artifacts/verification/verification.md'), path.join(roundDir, 'verification-before.md'))
    await archiveIfPresent(path.join(resolved, 'artifacts/verification/acceptance-results.json'), path.join(roundDir, 'acceptance-before.json'))
    const round = {
      id, status: 'repairing', taskIds, defects,
      openedAt: new Date().toISOString(),
      baselineRef: path.relative(resolved, roundDir).split(path.sep).join('/'),
      retests: [],
    }
    return await mutateFeature(resolved, {
      expectedVersion: input.expectedVersion,
      event: { type: 'qa.open', actor: input.actor, data: { roundId: id, taskIds } },
    }, (draft) => {
      draft.contextWiki = contextWiki
      draft.runtime.qaRounds = [...(draft.runtime.qaRounds || []), round]
      draft.runtime.activeTaskId = null
      // 只重开缺陷涉及的任务。历史审核仍可查，新轮次的返修次数从零开始计算。
      for (const taskId of taskIds) {
        draft.runtime.taskResults[taskId] = {
          ...draft.runtime.taskResults[taskId], status: 'repairing', reviewStatus: null, fixRound: 0,
        }
        const reviewKey = `task:${taskId}`
        if (draft.reviews?.[reviewKey]) draft.reviews[reviewKey] = { ...draft.reviews[reviewKey], fixRound: 0, evidenceChanged: true }
      }
      // 只撤销最终结论；范围、规格和计划的原批准不被复制或伪造。
      draft.approvals.final = null
      if (draft.reviews?.final) draft.reviews.final = { ...draft.reviews.final, fixRound: 0, evidenceChanged: true }
      if (draft.state === 'COMPLETE' || draft.state === 'FINAL_REVIEW') draft.state = 'VERIFYING'
    })
  } catch (error) {
    await rm(roundDir, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

/** 在当前候选上登记测试复测，不能把开发自测伪装为测试确认。 */
export async function recordQaRetest(featureDir, input = {}) {
  const resolved = path.resolve(featureDir)
  const { status, delivery } = await loadAcceptance(resolved)
  if (!Number.isInteger(input.expectedVersion) || ![input.actor, input.roundId, input.observation, input.confirmationRef, input.expectedSnapshotId].every(text) || !['passed', 'failed'].includes(input.result)) {
    throw new StoreError('INVALID_REQUEST', 'roundId, actor, result, observation, confirmationRef, expectedSnapshotId and expectedVersion are required')
  }
  if (status.control.version !== input.expectedVersion) throw new StoreError('VERSION_CONFLICT', 'Reload the feature before recording retest')
  if (status.state === 'COMPLETE') throw new StoreError('COMPLETE_IS_HISTORY', 'Open a QA round before recording a new retest')
  const round = (status.runtime?.qaRounds || []).find((item) => item.id === input.roundId)
  if (!round) throw new StoreError('UNKNOWN_QA_ROUND', `Unknown QA round: ${input.roundId}`)
  if (round.taskIds.some((id) => status.runtime?.taskResults?.[id]?.status !== 'passed' || status.runtime.taskResults[id].reviewStatus !== 'passed')) {
    throw new StoreError('QA_REPAIR_NOT_REVIEWED', 'All affected tasks need a current independent review before retest')
  }
  // 测试人员确认的是整单候选版本。除核对代码外，还要比较本次验证的输入清单，避免沿用单任务或旧环境下的结果。
  const expected = await readSnapshot(resolved, input.expectedSnapshotId)
  const current = await captureVerificationSnapshot(resolved, delivery)
  if (expected.gate !== 'verification' || expected.taskId !== null || !(await verifySnapshot(resolved, expected)).fresh ||
      expected.projectDigest?.digest !== current.projectDigest?.digest || JSON.stringify(expected.inputs) !== JSON.stringify(current.inputs)) {
    throw new StoreError('STALE_SNAPSHOT', 'Retest must identify the current feature candidate')
  }
  const retest = {
    result: input.result, actor: input.actor, observation: input.observation,
    confirmationRef: input.confirmationRef, snapshotId: expected.id,
    snapshotDigest: digest(await readFile(path.join(resolved, 'revisions/snapshots', `${expected.id}.json`))),
    recordedAt: new Date().toISOString(),
  }
  return mutateFeature(resolved, {
    expectedVersion: input.expectedVersion,
    event: { type: 'qa.retest', actor: input.actor, data: { roundId: round.id, result: input.result } },
  }, (draft) => {
    const target = draft.runtime.qaRounds.find((item) => item.id === round.id)
    target.retests = [...(target.retests || []), retest]
    target.status = input.result === 'passed' ? 'passed' : 'repairing'
    if (input.result === 'failed') {
      for (const taskId of target.taskIds) {
        draft.runtime.taskResults[taskId] = { ...draft.runtime.taskResults[taskId], status: 'repairing', reviewStatus: null, fixRound: 0 }
      }
      draft.approvals.final = null
      if (draft.reviews?.final) draft.reviews.final = { ...draft.reviews.final, evidenceChanged: true }
    }
  })
}

/** 最终放行前检查每轮复测是否对应当前候选；旧成功不能覆盖新代码。 */
export async function qaReadiness(featureDir, status) {
  const errors = []
  for (const round of status.runtime?.qaRounds || []) {
    const latest = round.retests?.at(-1)
    if (round.status !== 'passed' || latest?.result !== 'passed') {
      errors.push({ code: 'QA_RETEST_REQUIRED', message: `${round.id}: testing retest is pending` })
      continue
    }
    try {
      const snapshot = await readSnapshot(featureDir, latest.snapshotId)
      const bytes = await readFile(path.join(featureDir, 'revisions/snapshots', `${latest.snapshotId}.json`))
      if (!latest.snapshotDigest || digest(bytes) !== latest.snapshotDigest) throw new Error('retest snapshot changed')
      if (!(await verifySnapshot(featureDir, snapshot)).fresh) {
        errors.push({ code: 'QA_RETEST_STALE', message: `${round.id}: testing retest is for an older candidate` })
      }
    } catch {
      errors.push({ code: 'QA_RETEST_STALE', message: `${round.id}: retest snapshot is unavailable` })
    }
  }
  return { ok: errors.length === 0, errors }
}
