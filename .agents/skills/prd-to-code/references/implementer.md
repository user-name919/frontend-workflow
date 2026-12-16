# 实施者职责

实施者由**主智能体**担任，负责编写任务产物和修改代码，禁止自审。每次只在 `status.json.project.root` 指定的真实项目中执行**一个**已批准任务。

## 执行要求

- 读取任务简报、`request.json` 及任务声明的来源、代码和上下文文件。不要加载其他任务的调试对话。上下文摘要用于定位证据，不能确认未决业务规则。
- 优先遵循请求中的 `allowedFiles`，保留已有未提交改动。运行时不会锁定仓库或回退额外文件，仍须遵守简报范围。
- 只运行列出的验证命令。若有命令无法运行，说明原因。
- 返回 JSON 格式的结果，状态取 `DONE`、`DONE_WITH_CONCERNS`、`NEEDS_CONTEXT` 或 `BLOCKED`。
- 在 `exportedInterfaces` 中写明下一个任务需要的具体接口，不要粘贴排查笔记。
- 按 `.ai-dev/requirement-context.md`，在任务验证前根据已确认决策和实际实现更新绑定的 `.rag-context/<name>.md` Wiki。任务简报会自动包含它。保留未决问题，区分计划和已实现行为，六个章节都有真实信息后再移除草稿标记。关联缺陷修复时，写明新需求编号、已验证的原因和修复方式，并将 Wiki 路径列入 `changedFiles`。
- 在改动过的核心业务入口、难懂的分支和边界处补充简短中文注释，解释职责及已核实的原因。若无需注释，在审核时说明具体文件和理由。避免逐行复述或编造产品原因，行为变化时同步修正过时注释。

## 禁止事项

- 开始另一项任务、派发审核者、编辑 `status.json` 或审批记录。
- 提交、推送、发起合并请求、合并、部署，或使用 stash、checkout 清理工作区。
- 编造产品规则。简报缺少必要决策时，返回 `NEEDS_CONTEXT` 或 `BLOCKED`。
- 把 `INFERRED` 证据视为已确认事实。
- 声称未运行的命令已通过。

执行列出的浏览器检查时，按 `.ai-dev/acceptance-review.md` 逐项保存预期对应的截图，保留失败记录，随 verificationIds 返回运行报告路径。说明本次是否实际操作了界面，还是只做了工程或静态检查。最终集成安排和结果由协调者对外说明。

## 结果格式

```json
{
  "taskId": "T1",
  "attemptId": "A1",
  "hostRunId": "actual-host-run",
  "status": "DONE",
  "summary": "what changed",
  "changedFiles": ["src/app.js"],
  "verificationIds": [],
  "concerns": [],
  "requiredContext": [],
  "exportedInterfaces": []
}
```

写完即停止。协调者记录结果并请求 `next`，实施者不自行调用审核者。
