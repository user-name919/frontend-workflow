# 前端 SDD 工作流

## 多项目工作空间

从安装工作流的仓库根调用脚本。子模块内可通过 `git rev-parse --show-superproject-working-tree` 逐层找到安装目录。已有单项目需求沿用原流程。新需求可先运行 `node .ai-dev/scripts/inspect-workspace.mjs`。命令根据 Git 子模块和 `package.json` 建议项目及依赖，只输出供核对的配置。不要把样例或工具包直接当作业务项目。

需要划分业务项目时，先确认 `.ai-dev/workspace.json`。它的 `schemaVersion` 为 1，`repositories` 每项含 `id` 和 `path`，包括 `.` 和每个子模块。`projects` 每项含 `id`、`path`、`repositoryId`，可选 `dependencies`、`description`、`conventions`。路径都相对工作空间。没有配置的子模块默认一仓一项目。子模块未初始化时先报告具体路径，保留本地代码、分支和引用。

当 `status.workspace` 存在时，请按以下步骤操作。

1. 确认各仓库的开始版本和原有改动。把可写、只参考、需要验证的项目编号分别写入 `intake.json` 的 `projectScope.writeProjects`、`readProjects`、`verifyProjects`，最后一组包括直接、间接使用改动项目的应用。对照业务入口、接口、依赖和历史上下文向人说明依据。
2. 在 `delivery.json` 每个任务中声明一个 `projectId`，文件写完整工作空间相对路径，关联任务用 `dependsOn`。`verification.checks` 每项声明 `projectIds` 数组。单项目命令默认在所属目录运行，多项目命令默认在根目录运行，显式 `cwd` 相对工作空间。`finalCheckIds` 覆盖验证范围，多个可写项目要有一项覆盖它们的联合 `acceptance` 检查，验证实际业务流和各端运行版本。
3. 调用 `record-code-changes.mjs` 时提供完整路径集合。审核总清单及 `artifacts/coding-changes/repositories/<id>/` 下逐仓清单和补丁，核对各端契约和联合验收。代码改变后重新生成、验证。交付时分别说明各仓库基线、当前提交和父仓库引用差异，保持人工提交与版本管理。

## Workspace

每个需求保存在 `.ai-dev/features/<requirement-id>/`：

```text
features/<requirement-id>/
├── status.json
├── artifacts/
│   ├── analysis/
│   ├── design/
│   ├── coding-changes/
│   │   ├── coding/
│   │   ├── changed-files.json
│   │   └── changes.patch
│   └── verification/
└── revisions/
```

来源文档存在业务编号时优先使用；只有需求名称时自动生成 `REQ-YYYYMMDD-XXXXXX`。生成后的 ID 永不随标题变化。后续获得的正式编号写入 `status.json.externalIds`。

## 本地工作流看板

在已配置工作流的项目根目录运行 `node .ai-dev/scripts/dashboard.mjs`，使用终端输出的本机地址查看需求阶段、逐次执行活动及时间戳，并阅读渲染后的 Markdown 产物和 Mermaid 图。页面只读，不替用户审批或推进阶段。

脚本与 Cursor Hook 的运行记录保存在 `.ai-dev/runtime/dashboard/`，默认不纳入 Git；Skill 活动由 Agent 在允许写入时上报。Agent 通过 `WORKFLOW_SKILL_RUN_ID` 显式关联该 Skill 调用的脚本，不能仅根据时间推断调用关系。记录不可用不会阻止工作流，未记录的历史活动和只读环境中的活动不能推断为未执行。关闭终端或按 `Ctrl+C` 即可停止看板。

## 状态

```text
INGEST
  -> SCOPE_REVIEW
  -> SPEC_REVIEW
  -> PLAN_REVIEW
  -> IMPLEMENTING
  -> VERIFYING
  -> FINAL_REVIEW
  -> COMPLETE
```

未完成的状态可以转为 `BLOCKED`。默认各审核点需在 `status.json` 中记录人工批准后才能通过；已有或明确授权的 spec/plan 委派仍按下述协议处理。

`COMPLETE` 是历史终态。后续 Bug 修复使用 `next --request <json文件>`，请求内容为 `{"intent":"bugfix"}`，然后按 `start_follow_up` 用 `init-change.mjs --follow-up <原需求ID>` 建立新需求，复用原 Wiki 和确认依据；不能因旧需求已完成而结束本次修复，也不重写旧批准。

`state` 只表示当前执行阶段，`status.json.consistency` 单独记录产物修订号、过期产物和最近一次变更。修改上游产物时保持当前 state，在当前阶段同步刷新下游产物，不通过回退状态重跑流程。

`status.json.schemaVersion` 当前为 `2`。所有状态写入经 `scripts/lib/workspace-store.mjs` 原子提交（`control.version` + 事件）。旧 Workspace 需先迁移，不可静默升级：

```bash
node .ai-dev/scripts/workflow-control.mjs <feature-dir> inspect
node .ai-dev/scripts/workflow-control.mjs <feature-dir> migrate
```

`inspect` 只读，不修改状态。迁移会备份到 `revisions/migration-v1-status.json`，标记 `control.artifactStatus=NEEDS_STRUCTURED_IMPORT`，**不**自动批准，也**不**提供新的质量保证。结构化导入：

```bash
node .ai-dev/scripts/import-artifacts.mjs <feature-dir> draft --request draft-input.json
node .ai-dev/scripts/import-artifacts.mjs <feature-dir> accept --draft revisions/import-draft.json --request accept.json
```

来源/需求/问题以 `artifacts/analysis/intake.json` 为权威；验收/任务以 `artifacts/design/delivery.json` 为权威。对应 Markdown 表格由渲染生成，禁止手工双维护：

```bash
node .ai-dev/scripts/render-artifacts.mjs <feature-dir>
```

阶段准入（结构检查 ≠ 语义正确）：

```bash
node .ai-dev/scripts/validate-change.mjs <feature-dir> --gate scope --json
node .ai-dev/scripts/validate-change.mjs <feature-dir> --gate plan --json
```

阶段迁移、阻断与恢复、人工批准：

```bash
node .ai-dev/scripts/workflow-control.mjs <feature-dir> transition --request request.json
node .ai-dev/scripts/workflow-control.mjs <feature-dir> block --request request.json
node .ai-dev/scripts/workflow-control.mjs <feature-dir> resume --request request.json
node .ai-dev/scripts/workflow-control.mjs <feature-dir> approve --request request.json
```

修改类请求必须包含 `expectedVersion`（等于当前 `control.version`）。`approve` 还必须提供人工决定来源 `decisionRef`。`BLOCKED` 恢复只回到 `control.blocked.suspendedFrom`，并重新校验前置批准；缺少 `suspendedFrom` 时需人工指定原阶段后再恢复。

### 独立审核（协议层）

开发前的 `scope`/`spec`/`plan` 由主 Agent 对照来源检查、运行门禁校验并交人工确认，常规流程不制独立审核包、不派审核子 Agent；材料变更后也由主 Agent 更新并重新交人工确认。开发任务和最终代码验收保留独立审核。

默认 `policy.mode=strict`。兼容已有委派或用户明确要求单独审核的情形：仅当用户对本需求明确 `delegate` 后，`spec`/`plan` 可由**独立**审核 `verdict=pass` 作为放行依据（写入 `status.reviews`，不伪造 `approvals.*.approvedBy`）；委派本身不会自动派审核子 Agent。`scope`/`final` 始终人工。

```bash
node .ai-dev/scripts/workflow-control.mjs <feature-dir> delegate --request delegate.json
node .ai-dev/scripts/record-review.mjs <feature-dir> validate --request request.json --report report.json
node .ai-dev/scripts/record-review.mjs <feature-dir> accept --request request.json --report report.json
```

编排下一步（进行中先 reconcile，`COMPLETE` 只读取历史状态；不创建 run）。主 Agent 写产物和改代码。任务进入 `review_pending` 后**立刻**派审核子 Agent，不要等用户打字。子 Agent 必须写出审了哪些、通过/未通过/无法确定及原因；通过则给主 Agent 抛 `review.passed` 并 `next`，无法确定必须告诉用户。Cursor `stop` hook 在主 Agent 停下来未派时自动补一句。Node 不能自己 Task/spawn。

```bash
node .ai-dev/scripts/workflow-control.mjs <feature-dir> next
node .ai-dev/scripts/prepare-task.mjs <feature-dir> T1
node .ai-dev/scripts/record-task-result.mjs <feature-dir> start --request start.json
node .ai-dev/scripts/record-task-result.mjs <feature-dir> accept --request accept.json --report result.json
node .ai-dev/scripts/run-verification.mjs <feature-dir> --request verify.json
```

开发任务和最终代码审核包由主 Agent 用 `prepare-review` 从**已确认需求**生成并 `seal`；**审核子 Agent** 用 `review-delivery` 出报告。两者的 v1 JSON **不能**直接交给 `record-review.mjs`，必须先 `adapt`，再 `decide`。任务 `pass` 只放行该任务，最终整单仍须人工批准。主 Agent 不得自审自称独立。

中断恢复：先 `record-task-result inspect`，确认主 Agent 的写入已停后再 `workflow-control recover`（`confirmWorkerStopped: true`）。没有项目级写入锁。

收到奥丁返回的宙斯 Bug 时，将筛选出的单条原始对象（含 `id`、`steps`）交给 `node .ai-dev/scripts/zeus-images.mjs fetch <feature-dir> <bug.json>`。返回 `ready` 后，用原始文字和 `images[].file` 复现问题。若返回 `login_required`，仅在 `notify` 为真时提醒开发者执行 `node .ai-dev/scripts/zeus-images.mjs login <feature-dir>`。成功补登后重新取该 Bug，以核对所有截图。`incomplete` 表示有附件仍需核实。

## 产物一致性

初始化需求时自动创建并绑定 `.rag-context/<具体需求名称>.md` 草稿，主 Agent 按 [需求上下文与业务注释](requirement-context.md) 填写六部分并移除草稿标记。分析/规则确认、方案变化、任务完成时同步；Bug 修复复用并更新原 Wiki。任务简报和最终变更清单自动包含该文档；验证和审核快照绑定它的当前内容。整单审核前检查文档结构、需求 ID 和代码注释；语义仍须独立审核，不能以摘要代替来源或批准。

修改已经生成的产物前，传入它相对需求 Workspace 的路径：

```bash
node .ai-dev/scripts/update-consistency.mjs <feature-dir> mark artifacts/design/frontend-spec.md
```

脚本根据 `.ai-dev/artifact-graph.json` 标记传递下游、清除受影响的历史批准，并在 `revisions/revision-NNNN.json` 保存事件。Agent 更新下游产物后，只对实际刷新的文件执行：

```bash
node .ai-dev/scripts/update-consistency.mjs <feature-dir> resolve <artifact-path...>
```

存在过期产物时不得通过审核点。`revisions` 是一致性演进记录，不代表状态回退。

## 证据标签

| 标签 | 含义 | 能否转为任务？ |
| --- | --- | --- |
| `CONFIRMED` | 来源文档中已明确说明 | 是 |
| `USER_CONFIRMED` | 已由人工审核者明确确认 | 是 |
| `CODE_EVIDENCE` | 已通过仓库代码直接证实 | 是，但必须与范围一致 |
| `INFERRED` | 合理但未明确写出的推断 | 否 |
| `CONFLICTED` | 不同来源之间存在冲突 | 否 |
| `CONTRACT_GAP` | 接口字段或职责归属无法端到端闭环 | 否 |
| `NOT_LOCATED` | 当前仓库中不存在对应实现 | 否 |
| `OUT_OF_SCOPE` | 属于后端、其他仓库或已排除的系统 | 否 |

## 职责分类

- `FRONTEND_BEHAVIOR`
- `BACKEND_DATA`
- `API_CONTRACT`
- `CROSS_REPOSITORY`
- `DESIGN_ASSET`
- `VERIFICATION`
- `UNKNOWN`

只有已批准的 `FRONTEND_BEHAVIOR`、`API_CONTRACT` 消费侧事项和 `VERIFICATION` 事项，才能进入当前仓库的实施计划。

## 阶段 1：INGEST

1. 使用 `init-change.mjs` 创建需求 Workspace；记录需求 ID 来源和真实项目基线。
2. 用 `templates/prd-input.md` 或既有材料整理 `artifacts/analysis/intake.json`（来源、证据、需求、问题）；非标准 PRD 由 Agent 整理草稿，原文只作证据。
3. 运行 `render-artifacts.mjs` 生成 source-index / evidence / open-questions 视图。
4. 从摘录中移除凭据、访问令牌、Cookie 和个人数据。
5. 直接检查真实项目的说明文件、依赖清单、锁文件、脚本、构建配置、源码结构、Git 状态和已有本地改动。
6. 根据仓库证据判断框架、版本、包管理器、代码规范和可用命令，不使用预设项目类型。
7. 不得修改业务代码。
8. 写清 `scope.md` 后，将状态转为 `SCOPE_REVIEW`，然后停止。

## 审核点 1：SCOPE_REVIEW

人工确认目标仓库、前后端职责、排除项、冲突和未知事项。在记录 `approvals.scope` 前不得继续。

## 阶段 2：SPEC

1. 先写 `delivery.json`（验收、任务链接），再渲染 `acceptance.md` / `traceability.md`。这些表是机器台账的阅读视图，不要手改。
2. 另写 `artifacts/design/frontend-spec.md` 作为给开发人员看的技术方案副产物：目标、需求对照、空/失败/重试。编号只引用 `intake.json` 的 FR-* 和 `delivery.json` 的 AC-*，不要另起一套。
3. 必须用 fenced Mermaid 画出至少一张 `flowchart`（或 `graph`）主流程，以及一张 `sequenceDiagram` 时序。图中的页面状态、操作和接口必须能在已确认需求或契约里找到；不要从现有实现反推产品规则。适用时再补状态图；不适用写原因。
4. 除非已批准约束明确要求，否则不写入无必要的实现选择。`render-artifacts.mjs` 不得覆盖本文件。
5. 按下文「面向技术评审的派生方案」生成评审阅读版并封存两版比较记录，通过 spec 校验后将状态转为 `SPEC_REVIEW`，然后停止。

## 审核点 2A：SPEC_REVIEW

必须关闭阻断性问题，并由人工记录 `approvals.spec`。

## 阶段 3：PLAN

1. 将需求映射到真实项目中的文件、符号、路由、状态、API 和验证命令。
2. 生成 `artifacts/design/implementation-plan.md` 和 `artifacts/design/tasks.md`。
3. 标记未定位事项，不创建基于推测的文件。
4. 将状态转为 `PLAN_REVIEW`，然后停止。

## 审核点 2B：PLAN_REVIEW

人工审核文件范围、任务顺序、契约假设和验证方案，并记录 `approvals.plan`。

## 阶段 4：IMPLEMENTING

1. 确认当前真实项目根目录与 `status.json.project.root` 一致；不创建强制 Worktree。
2. 主 Agent 按 `next` 一次只做当前任务（如 T1），在真实项目中改代码。做完后制包，派审核子 Agent。
3. 子 Agent 只回答「该任务是否达到已确认目标」。`pass` 放行后主 Agent 才做 T2。代码/证据问题回主 Agent；产品权问题直接给人。没有项目级写入锁，也不因多改了文件自动回滚。
4. 执行任务对应验证并更新任务和追踪关系。
5. 将本需求涉及的全部文件传给：

```bash
node .ai-dev/scripts/record-code-changes.mjs <feature-dir> <file...>
```

6. `coding-changes/coding` 只作为现存修改文件的实时导航；删除文件只记录在清单和 Patch 中。
7. 当范围变化或出现契约缺口时停止实施，在当前状态标记并刷新受影响产物后请求重新审核。

## 阶段 5：VERIFYING

需求验收使用 delivery v2，具体结构和命令见 [acceptance-testing.md](acceptance-testing.md)，由同级 acceptance-testing Skill 辅助。方案阶段定义来源和 AC，计划阶段补 TC/环境/check；IMPLEMENTING 的每个任务在 DONE 交审前运行 verifyIds。此阶段使用 scope=feature 在最终候选版本重新执行所有 finalCheckIds，不复用任务历史成功作为整单结果。旧 delivery v1 需要显式升级。

1. 从真实项目脚本和配置确认实际存在的 lint、类型检查、测试和构建命令。
2. 执行自动化验收检查，并让开发人员在同一个真实项目环境审核页面效果。
3. 在 `artifacts/verification/verification.md` 记录准确命令、结果、人工检查和剩余风险。
   执行器同时生成 `artifacts/verification/index.html` 总览与每轮 `report.html`。按 [验收截图与可读报告](acceptance-review.md) 保存逐预期截图，在对话中说明触发阶段、真实环境、业务场景、结果及未测项，并给出可点击路径。
4. 重新运行代码变更记录脚本，确保 `changed-files.json` 和 `changes.patch` 是最终状态。
5. 确认 `staleArtifacts` 为空，将状态转为 `FINAL_REVIEW`，然后停止。

## 审核点 3：FINAL_REVIEW

进入本阶段前必须自动化验收就绪；计划内人工项可以 pending。确认后通过 record-manual-check 登记实际观察及候选版本、重新封存与独立复审，最终 approve/COMPLETE 才放行。必需真实联调未执行、skip/flaky、缺报告或过期运行都不能完成。模拟接口通过只说明该环境下前端行为已验证。

展示文件清单、最终 Patch、追踪关系、验证结果、未验证事项和回滚说明。人工记录 `approvals.final` 后才能进入 `COMPLETE`。工作流不会自动 commit、push、创建 PR、merge 或 deploy。

## 面向技术评审的派生方案

保留 `artifacts/design/frontend-spec.md` 的编号、图和任务提取方式。写完编号版后，由主 Agent 基于该版及真实项目证据生成 `artifacts/design/技术方案-技术评审使用.md`。评审版面向人讲解，不要求正文引用 FR/AC；按目标、项目现状、整体方案、关键实现与取舍、边界风险、验证方式组织。必须分别用 `## 架构图` 和 `## 流程图` 放置两张 fenced Mermaid flowchart/graph；架构图区分现有模块与本次变化，必要时另补时序图。禁止增加编号版和已确认契约中没有的业务规则；新增技术决策先同步编号版。

交审前逐项对照两版：范围、行为、接口、异常边界、技术决策、是否新增规则。写独立的比较记录 JSON（可从模板 `review-scheme-sync.json` 起草）：

- `schemaVersion: 1`、`checkedBy` 为实际检查者标识。
- `coverage` 的键覆盖所有 included FR 和全部 AC；值为 `{ "section": "评审版中真实存在的章节标题", "evidence": "两版相关段落及一致性说明" }`。编号只保存在记录中。
- `checks` 的 `scope / behavior / contracts / boundaries / technicalDecisions / noAddedRules` 各填 `{ "result": "pass", "evidence": "实际对照位置及结论" }`。有差异先修复，不得为封存填假 pass。
- `digests` 由脚本计算，不手填。版本一致不代表语义一致；主 Agent 在前置审核点直接对照两版和需求原文，最终独立审核时审核者再核对。

```sh
node .ai-dev/scripts/sync-review-scheme.mjs <feature-dir> seal --request comparison.json
node .ai-dev/scripts/sync-review-scheme.mjs <feature-dir> check
```

脚本只封存比较记录，不生成正文、不批准门禁、不自动清 stale。spec/plan/final 门禁检查图、覆盖和内容哈希，阻止缺失或过期的评审材料。`render-artifacts.mjs` 不覆盖任一方案。

更新时：先 `update-consistency mark` 对应文件，再修改。编号版、intake 或 delivery 改变后同步评审版，重做比较并 seal；仅评审版措辞调整也需重做比较。完成后只对已同步的评审版和 `review-scheme-sync.json` 以及其他实际刷新产物执行 resolve，再按原流程重新审核受影响批准。评审提出业务或技术修改时先更新编号版，再更新评审版。不得用评审版替代任务实现输入。

旧 Workspace 升级模板/脚本后，在下一次 spec/plan/final 审核前补齐这两份文件并重做比较，不自动生成通过记录，也不回退状态。
