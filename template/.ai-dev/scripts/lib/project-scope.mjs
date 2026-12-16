import { ownerOf, validPath } from './workspace.mjs'
import { StoreError } from './workspace-store.mjs'

export function impactedProjects(projects, writes) {
  const affected = new Set(writes)
  for (const id of affected) {
    for (const project of projects) {
      if (project.dependencies?.includes(id)) affected.add(project.id)
    }
  }
  return [...affected]
}

function requireScope(condition, detail) {
  if (!condition) throw new StoreError('INVALID_PROJECT_SCOPE', detail)
}

// 项目授权来自已确认的 intake，任务只可缩小范围。需求 Wiki 由工作流单独加入。
export function checkProjectScope(status, intake, delivery) {
  if (!status.workspace) return
  const { projects, repositories } = status.workspace
  const scope = intake.projectScope
  for (const key of ['writeProjects', 'readProjects', 'verifyProjects']) {
    const ids = scope?.[key]
    requireScope(Array.isArray(ids) && ids.every(id => projects.some(p => p.id === id)), 'intake.projectScope.' + key)
  }
  const { writeProjects, verifyProjects } = scope
  requireScope(writeProjects.length, 'No writable project')
  for (const id of impactedProjects(projects, writeProjects)) {
    requireScope(verifyProjects.includes(id), 'Missing affected project in verifyProjects: ' + id)
  }
  if (!delivery) return
  const checks = delivery.verification?.checks || []
  for (const task of delivery.tasks || []) {
    requireScope(writeProjects.includes(task.projectId), task.id + ': projectId outside writeProjects')
    for (const file of task.files || []) {
      if (file.path === status.contextWiki?.path) continue
      const project = validPath(file.path) && ownerOf(projects, file.path)
      requireScope(project?.id === task.projectId && project.repositoryId === ownerOf(repositories, file.path)?.id,
        task.id + ': file outside project ' + task.projectId + ': ' + file.path)
    }
    for (const id of task.verifyIds || []) {
      requireScope(checks.find(c => c.id === id)?.projectIds?.includes(task.projectId), task.id + ': unrelated check ' + id)
    }
  }
  for (const check of checks) {
    const ids = check.projectIds
    requireScope(Array.isArray(ids) && ids.length && new Set(ids).size === ids.length &&
      ids.every(id => verifyProjects.includes(id)), check.id + ': invalid projectIds')
    const dir = checkDirectory(status, check)
    const owner = validPath(dir) && ownerOf(projects, dir)
    requireScope((ids.length > 1 && dir === '.') ||
      (owner && ids.includes(owner.id) && owner.repositoryId === ownerOf(repositories, dir)?.id), check.id + ': invalid project cwd')
  }
  const final = checks.filter(c => delivery.verification.finalCheckIds?.includes(c.id))
  for (const id of verifyProjects) {
    requireScope(final.some(c => c.projectIds.includes(id)), 'Missing final verification for ' + id)
  }
  if (new Set(writeProjects).size > 1) {
    requireScope(final.some(c => c.kind === 'acceptance' && writeProjects.every(id => c.projectIds.includes(id))),
      'Missing joint acceptance check for ' + writeProjects.join(', '))
  }
}

export function checkDirectory(status, check) {
  if (!status.workspace || check.cwd || check.projectIds?.length !== 1) return check.cwd || '.'
  return status.workspace.projects.find(p => p.id === check.projectIds[0])?.path
}
