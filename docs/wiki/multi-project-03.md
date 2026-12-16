# 第三批　让任务和验收知道自己属于哪个项目

## 沿着一次需求看配置

以 [第一批示例](multi-project-01.md) 为例。管理端设置作业截止时间，学生端展示结果。分析时先在 `artifacts/analysis/intake.json` 中填写范围，和需求一起提交范围确认。

```json
{
  "projectScope": {
    "writeProjects": ["admin", "web"],
    "readProjects": [],
    "verifyProjects": ["admin", "web"]
  }
}
```

[checkProjectScope](../../template/.ai-dev/scripts/lib/project-scope.mjs) 检查可修改项目、参考项目、需验证项目三组编号。`readProjects` 记录只需参考的上下文，文件写入仍由 `writeProjects` 和任务清单限定。`impactedProjects` 按 `dependencies` 从被改项目反查直接和间接使用者。使用者进入验证范围，无需给它们增加写权限。

在 `artifacts/design/delivery.json` 原有任务上添加 `projectId`，按项目拆任务，用 `dependsOn` 记录依赖。下面是需要合并进任务和检查的字段片段，完整计划还需要原来的需求关联、验收用例和执行命令。

```json
{
  "tasks": [
    {"id":"T1","projectId":"admin","files":[{"path":"apps/admin/item.txt","operation":"modify"}],"verifyIds":["admin-build"]},
    {"id":"T2","projectId":"web","files":[{"path":"apps/web/item.txt","operation":"modify"}],"verifyIds":["web-build"]}
  ],
  "verification": {
    "checks": [
      {"id":"admin-build","kind":"engineering","projectIds":["admin"]},
      {"id":"web-build","kind":"engineering","projectIds":["web"]},
      {"id":"flow","kind":"acceptance","projectIds":["admin","web"],"cwd":"."}
    ],
    "finalCheckIds":["admin-build","web-build","flow"]
  }
}
```

## 取舍与边界

[prepareTask](../../template/.ai-dev/scripts/prepare-task.mjs) 把项目配置和范围传入任务请求，说明里带上 `description`、`conventions` 和运行目录。任务按项目串行，工作空间相对路径在计划、审核、返修之间保持一致。每个仓库独立列文件，避免父仓库只看见子模块目录。

[runVerification](../../template/.ai-dev/scripts/lib/verification.mjs) 默认在单个检查所属的项目中运行，多项目检查默认从工作空间根运行。显式 `cwd` 始终相对工作空间。检查覆盖的项目写入执行记录。多个可写项目需要一次覆盖这些项目的联合业务验收。仅把构建命令标记成多项目检查不会满足这项要求。实际操作步骤、依赖服务和证据仍由原有验收环境和用例描述，脚本不能根据标签判断业务是否已真正互通。

## 遇到的问题和验证

临时仓库只拷贝模板时，命令执行成功，写验收结果却找不到 `artifact-graph.json`。通过复制完整安装目录修正夹具，保留了产物一致性检查。

`node --test test/multi-project.test.mjs test/task-brief.test.mjs test/gates.test.mjs test/acceptance.test.mjs` 在第三批通过 20 项。覆盖了依赖遗漏、越界文件、缺少联合验收、子仓库任务快照和验证命令真实工作目录。
