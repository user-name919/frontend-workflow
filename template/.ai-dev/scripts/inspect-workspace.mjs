/** 只读列出已安装工作空间里的仓库和候选项目。输出供人确认，不能自动覆盖业务配置。 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gitText, inspectWorkspace, validPath, workflowRoot } from './lib/workspace.mjs'

export async function suggestWorkspace(start) {
  const root = await workflowRoot(start)
  const workspace = await inspectWorkspace(root)
  const repositories = workspace.repositories.map(({ id, path }) => ({ id, path }))
  if (workspace.configDigest) return { schemaVersion: 1, repositories, projects: workspace.projects }
  const projects = []
  const names = new Map()
  const packages = new Map()
  for (const repo of repositories) {
    const dir = path.join(root, repo.path)
    const listing = await gitText(dir, 'ls-files', '-z', '--cached', '--others', '--exclude-standard',
      '--', 'package.json', ':(glob)**/package.json')
    const manifests = listing.split('\0').filter(file => file && validPath(file) && !file.split('/').includes('node_modules'))
    if (!manifests.length) projects.push({ ...repo, repositoryId: repo.id })
    for (const file of new Set(manifests)) {
      const manifest = JSON.parse(await readFile(path.join(dir, file), 'utf8'))
      const relative = path.posix.join(repo.path, path.posix.dirname(file))
      const base = (manifest.name || path.basename(relative)).replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^[^a-zA-Z0-9]+/, '') || repo.id
      let id = base
      let count = 1
      while (projects.some(p => p.id.toLowerCase() === id.toLowerCase()) ||
        repositories.some(entry => entry.id !== repo.id && entry.id === id)) id = base + '-' + ++count
      const project = { id, path: relative, repositoryId: repo.id }
      if (manifest.description) project.description = manifest.description
      projects.push(project)
      if (manifest.name) names.set(manifest.name, names.has(manifest.name) ? null : id)
      packages.set(project, manifest)
    }
  }
  for (const [project, manifest] of packages) {
    const deps = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies, ...manifest.peerDependencies })
    project.dependencies = deps.map(name => names.get(name)).filter(id => id && id !== project.id)
  }
  return { schemaVersion: 1, repositories, projects }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(await suggestWorkspace(process.cwd()), null, 2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
