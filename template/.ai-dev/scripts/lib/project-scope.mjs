import { ownerOf, validPath } from './workspace.mjs'
import { StoreError } from './workspace-store.mjs'

export function impactedProjects(projects, writes) {
  // 从可写项目反向查找依赖它的项目。Set 遍历也会访问新加入的项，既覆盖间接依赖，又避免循环依赖重复入队。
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
      // 先找文件所属的业务项目，再核对实际 Git 仓库，防止父目录的写权限越过子模块边界。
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
  // 各项目单独通过，仍可能在跨项目协作时出错。至少一项最终验收须同时覆盖所有写入项目。
  if (new Set(writeProjects).size > 1) {
    requireScope(final.some(c => c.kind === 'acceptance' && writeProjects.every(id => c.projectIds.includes(id))),
      'Missing joint acceptance check for ' + writeProjects.join(', '))
  }
}

// 单项目命令默认在项目目录运行，跨项目命令默认从工作空间根目录启动。声明了 cwd 时沿用显式路径。
export function checkDirectory(status, check) {
  if (!status.workspace || check.cwd || check.projectIds?.length !== 1) return check.cwd || '.'
  return status.workspace.projects.find(p => p.id === check.projectIds[0])?.path
}
