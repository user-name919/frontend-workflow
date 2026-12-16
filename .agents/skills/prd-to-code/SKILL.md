---
name: prd-to-code
description: 将前端产品需求文档（PRD）、接口文档和仓库证据转为需要逐阶段审核的实施流程。也用于修复本工作流管理的功能缺陷，包括已完成的需求，继续维护原需求 Wiki 和证据。区分前端与外部职责，不自动提交、合并或部署。
---

# 从产品需求到代码

先找到仓库根目录，完整阅读 `.ai-dev/workflow.md` 和 `.ai-dev/constitution.md` 后再行动。

如果当前 Git 子模块没有工作流文件，沿 Git 父仓库逐级向上查找最近安装了工作流的仓库。所有需求路径都以它的根目录为准。存在 `status.workspace` 时，按工作流的多项目章节处理 `projectScope`、`projectId`、`projectIds` 和各仓库的证据。

## 按状态执行

1. 在 `.ai-dev/features/` 下定位当前需求，或运行 `node .ai-dev/scripts/init-change.mjs --title <name> [--id <requirement-id>] [--id-source document|user]` 初始化。修复缺陷时，即使用户没提供需求文档，也要搜索项目 Wiki 和需求记录。若原需求处于 `COMPLETE`，通过请求文件向 `workflow-control next` 传入 `{"intent":"bugfix"}`，再用 `init-change.mjs --title <fix> --follow-up <completed-id>` 创建关联的新需求。继续在新需求中处理，沿用绑定的原 Wiki。不能因原需求已完成而停止，也不能修改原审批记录。修复进行中的需求时，在准备任务时传入 `--bugfix`。`repairing` 任务由系统自动识别。
2. 读取 `status.json`，只做当前状态允许的工作。如果 `schemaVersion` 缺失或为 `1`，先运行 `node .ai-dev/scripts/workflow-control.mjs <feature-dir> inspect`，再运行 `migrate`，完成后才能进行其他写入。迁移时禁止虚构审批记录。
3. 每项结论都要有原始文档或仓库证据，按工作流定义标注证据类型。
4. 分清前端行为、后端职责、接口契约、跨仓库工作和验证要求。
5. 在 `scope`（范围）、`spec`（规格）和 `plan`（计划）阶段，由主智能体核对材料及其来源，运行门禁校验，再提交人工审批。常规流程中，这三个阶段不准备独立审核包，也不派审核子智能体。不得代人批准。只能通过 `workflow-control.mjs approve` 记录审批，必须提供真实的 `decisionRef` 和 `expectedVersion`。默认采用严格策略。单个需求已有或明确要求的 `spec`、`plan` 授权（`delegate`）仍有效，但不会自动派发审核。`scope` 和 `final` 始终需要人工批准。
6. 只用 `workflow-control.mjs` 的 `transition`、`block`、`resume`、`delegate`、`next`、`recover` 操作控制流程，禁止手改 `status.json.state`。从 `BLOCKED` 恢复时，重新校验后返回 `suspendedFrom` 指定的阶段，禁止改状态跳过门禁。
7. 任务审核和最终代码审核先用 `prepare-review` 准备审核包，禁止从代码反推需求。再在**全新上下文**中用 `review-delivery` 独立审核。先执行 `record-review.mjs adapt` 再 `accept`。契约校验成功不代表门禁放行。先审规格，规格不通过就不审质量。最多返修三轮，之后交给人工。`self_check` 不计为独立审核。遵循 `references/reviewer.md` 和 `references/coordinator.md`。
8. 你是**主智能体**，负责撰写产物和修改代码。任务进入 `review_pending` 后，先通知用户即将启动审核子智能体，随即通过 Task/spawn 调用 `sdd-reviewer`，无需等用户输入 `/reviewer`。保存审核结果，展示 `summary.md` 中的检查项、结论（通过、未通过、`needs_human`）和原因。收到 `review.passed` 就执行 `next`，收到 `review.needs_human` 就向用户说明原因，不得代为决定。Node 无法启动子智能体，详见 `dispatch-reviewer.md`。如果派发前就停止，Cursor 的 `stop` 钩子可能追加一次提醒。
9. 只以 `status.json.project.root` 记录的真实项目为代码来源。在那里查看、修改、运行并验证代码，让智能体和开发者共用同一套本地环境。
10. 根据仓库本身判断框架、版本、包管理器、命令和约定，不强制要求预设项目配置。
11. 每次只实施已批准的任务，尽量缩小改动范围，保留初始化需求时记录的已有改动。
12. 改完代码后，执行 `node .ai-dev/scripts/record-code-changes.mjs <feature-dir> <file...>`，只传入本需求影响的文件。`coding-changes/coding` 用于查看实时代码，`changes.patch` 用于保存持久快照。
13. 在规格和计划阶段，配合同级技能 `acceptance-testing` 设计有来源的 delivery v2 用例。提交 DONE 前，以 `scope=task` 和当前 `attemptId` 运行任务的全部 `verifyIds`。在 VERIFYING 阶段，对最终候选版本以 `scope=feature` 运行每个 `finalCheckId`。除退出码为 0 外，还需要逐用例原始报告、实际环境和仍然有效的输入。阅读 `.ai-dev/acceptance-testing.md` 了解数据格式、迁移和人工证据，阅读 `.ai-dev/test-runtime.md` 了解项目启动、可选依赖服务、入口参数和数据前提。计划阶段就要准备环境，执行前再确认。即使仓库没有现成测试，也不能因此把可执行的界面验收交给用户。刷新派生结果，重新封存变更过的审核证据。
14. 未经用户单独明确要求，禁止提交、合并、推送、发起合并请求、部署或修改外部系统。
15. Task/spawn 必须由宿主调用，Node 不会调用。任务 `pass` 会发出 `review.passed`，由主智能体继续执行。`needs_human` 必须展示给用户。详见 `references/review-authority.md`。

## 需求上下文与代码注释

按 `.ai-dev/acceptance-review.md` 向用户说明测试安排。先解释触发时机，每次任务或最终浏览器测试前说明真实环境和业务场景，结束后展示实测结果、剩余缺口和可点击的本地 HTML 报告及截图。独立审核结论与测试覆盖情况要分别说明。只跑过静态检查的任务不能标为已做浏览器测试。

按 `.ai-dev/requirement-context.md` 维护真实项目中绑定的 `.rag-context/<具体需求名称>.md` Wiki。初始化会创建带标记的草稿。用有出处的事实和实际实现替换提示文字，在审核前移除 `<!-- requirement-context:draft -->`。验证前更新文档，关联缺陷修复时记录新需求编号、实际原因和修复方式，并将路径加入 `changedFiles`。任务简报、变更记录和证据快照都会包含绑定文件。保留全部六个章节和未决事项，不能用 Wiki 确认尚未定论的规则。在改动过的核心业务入口、难懂的分支和边界处补充简短中文注释，解释职责和已核实的原因。不适合写注释时，在审核中说明具体文件和理由。更新过时注释，不编造原因。

最终候选版本检查前完成所有源码和上下文修改。最终批准或进入 COMPLETE 后，不要为了在摘要中写上完成标记而改动候选版本。通过对话或状态记录说明进度。

## 保持产物一致

- 修改现有工作流产物前，运行 `node .ai-dev/scripts/update-consistency.mjs <feature-dir> mark <artifact-path>`。
- 读取 `status.json.consistency.staleArtifacts`，更新所有受影响的下游产物。只对实际更新的文件执行 `node .ai-dev/scripts/update-consistency.mjs <feature-dir> resolve <artifact-path...>`。
- 刷新产物时让 `status.json.state` 保持在当前执行阶段，不要为了同步上下文回退状态。
- 已获批产物变化后，受影响的审批随之失效。刷新过期产物后，在当前状态重新请求人工审核。
- 保留 `<feature-dir>/revisions/` 下的自动记录，供审计追溯，不能把它当作回滚指令。
- `staleArtifacts` 非空时不得通过审核门禁。

## 处理输入

- 优先使用 Markdown 原始文档。
- 如果 Markdown 内嵌 `data:image/...;base64` 或因此体积过大，先运行 `node .ai-dev/scripts/normalize-markdown-assets.mjs --input <raw.md> --out-dir .ai-dev/inbox/<slug>`，也可使用 `--feature-dir <feature> --source-slug <slug>`。只分析生成的 `<original-basename>-clean.md`，按需读取 `assets/*`。不要完整读取仍含 base64 的原文件。`intake` 的来源定位应指向 `*-clean.md`。
- 对 Word 或 PDF 输入，使用可用的文档提取能力，保留标题、表格、图片引用及原文位置。
- 复制原文到变更产物前，识别并脱敏凭据和访问令牌。
- 截图和原型只作为辅助证据，不能据此补写未定义的行为。

## 处理异常

- 当前仓库找不到对应代码时，标记 `NOT_LOCATED`。
- 职责不属于当前仓库时，标记 `OUT_OF_SCOPE`，禁止生成占位代码。
- 接口定义不兼容或不完整时，标记 `CONTRACT_GAP`。
- 未决行为写入 `open-questions.md`，停在当前门禁。
- 即使推断看似合理，也不能直接当成需求。

提交任何门禁审批前，先运行 `node .ai-dev/scripts/validate-change.mjs <feature-dir> [--gate scope|spec|plan|final] [--json]`。结构校验通过仍需核对业务语义。

编号和关联关系优先以 `artifacts/analysis/intake.json` 和 `artifacts/design/delivery.json` 为准。用 `node .ai-dev/scripts/render-artifacts.mjs <feature-dir>` 重新生成 Markdown 视图，禁止手工维护生成的表格。

`frontend-spec.md` 是面向开发者的技术方案，沿用已有编号。起草 intake 和 delivery 后，用 Markdown 编写方案，包含 Mermaid 流程图 `flowchart`（或 `graph`）和时序图 `sequenceDiagram`。引用范围内的 FR-* 和 AC-* 编号。图中标签必须来自已确认的需求或契约，不能为了美观编造产品规则。禁止用 `render-artifacts.mjs` 覆盖此文件。

## 技术评审阅读版

编号版 frontend-spec.md 与现有任务提取保持不变。完成编号版后，按 `.ai-dev/workflow.md` 的「面向技术评审的派生方案」生成 `artifacts/design/技术方案-技术评审使用.md`，正文不要求 FR/AC，包含架构图、流程图及真实项目背景。逐项核对范围、行为、接口、边界、技术决策和无新增规则，登记 coverage 与证据，用 `sync-review-scheme.mjs seal --request comparison.json` 绑定当前版本。任何输入变化都需同步、重查、重新 seal 并 resolve；技术评审意见先回写编号版。代码实施仍使用现有编号版、台账与任务 brief。

## 在本地看板记录技能活动

如果看板记录脚本可用，且当前沙箱允许写入项目，就用以下命令记录本次技能活动。启动后保存返回的 `id`，在技能使用结束或智能体停止时用它结束记录。

```sh
node .ai-dev/scripts/record-observation.mjs start --skill prd-to-code --feature-dir <feature-dir>
node .ai-dev/scripts/record-observation.mjs finish --id <id> --project-root <project-root>
```

需求尚未初始化时，在 `init-change` 之前启动记录，用 `--project-root <project-root>` 替换 `--feature-dir`。这样初始化操作能关联到本次技能活动，活动仍归属项目。

使用技能期间调用工作流脚本时，必须在命令环境中通过 `WORKFLOW_SKILL_RUN_ID=<id>` 显式传入返回的活动编号。

```sh
WORKFLOW_SKILL_RUN_ID=<id> node .ai-dev/scripts/workflow-control.mjs <feature-dir> next
```

记录嵌套技能时也要显式传入同一个环境变量值，以便智能体上报父子关系。禁止仅凭时间推断关联。这些记录只能说明智能体上报了活动，不能证明宿主实际执行了技能。脚本不存在或没有写权限时，跳过记录并继续工作，不得扩大权限或声称已记录。只读审核者不得写入活动记录。
