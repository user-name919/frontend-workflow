# Frontend Work Flow

面向前端项目的 SDD（Specification-Driven Development）工作流：开发人员把 PRD、接口文档和原型交给 Codex 或 Cursor，AI 先生成可追溯的范围、前端技术方案和实施计划，经人工审核后在开发人员当前真实项目中修改、运行和验证代码。

工作流不预设 Vue、React、Node 或包管理器版本。Agent 从目标仓库的说明文件、依赖清单、锁文件、脚本和源码中判断真实技术环境。

外组前端专家若不熟悉本仓库文件：请先读 [docs/README.md](docs/README.md)（换编辑器、零件怎么串、能不能看见独立审核、25 问）。下面是安装和开工说明。

## 一键配置

前置条件：Node.js 18 或更高版本、Git，电脑能够访问 GitHub。

安装团队全部 Skills：

```bash
npx --yes github:user-name919/frontend-workflow install
```

进入真实前端项目后配置工作流：

```bash
npx --yes github:user-name919/frontend-workflow setup .
```

项目中会新增：

```text
.agents/skills/                 # Codex、Cursor 共用的团队 Skills
.ai-dev/                        # SDD 模板、Workspace 和脚本
.cursor/rules/prd-to-code.mdc   # Cursor 项目规则
```

安装器不会修改已有 `AGENTS.md`、Codex 配置或 Cursor Settings。目标文件存在且内容不同时，命令会在写入前停止。

### 宙斯 Bug 截图

使用取图功能的同事需要 Node.js 20 或更高版本、已安装的 Google Chrome，以及宙斯附件的访问权限。正常执行上面的 `install` 或 `setup` 时，安装器会自动准备一份共享驱动（约 13 MB）。这两个命令都可以独立准备驱动。每个业务项目只增加脚本，首次取图时才创建专用的 Chrome 用户目录。原有工作流仍支持 Node.js 18。

拿到奥丁返回的 Bug 列表后，先按需求和负责人筛出一条，把包含 `id` 和 `steps` 的原始对象存成 `bug.json`。在已配置工作流的项目根目录执行，例如：

```bash
node .ai-dev/scripts/zeus-images.mjs fetch .ai-dev/features/REQ-123 bug.json
```

- 返回 `ready` 时，工作流可以读取 `images[].file` 指向的本地图片。重复收到同一 Bug 时复用已下载的附件。当前支持宙斯上传目录下的 PNG 和 JPEG，文件后缀按实际内容确定。
- 首次需要登录或会话过期时返回 `login_required`（退出码 2）。按第一次提示运行下面的 `login`，在弹出的专用 Chrome 窗口完成公司登录。脚本会验证原图可读，并继续该需求的待取附件。其他需求可以在下次轮询时重试，或执行 `resume`。登录有效期和是否允许跨浏览器重启保留由公司登录系统控制。
- 取图失败或遇到不支持的图片返回 `incomplete`（退出码 1）。检查错误后可用 `resume` 重试待取附件，再对原 Bug 执行 `fetch` 确认所有截图齐全。自动轮询程序只在 `notify: true` 时提醒一次，只有 `ready` 才把本条 Bug 的截图交给修复步骤。

```bash
node .ai-dev/scripts/zeus-images.mjs login .ai-dev/features/REQ-123
node .ai-dev/scripts/zeus-images.mjs resume .ai-dev/features/REQ-123
```

截图保存在需求的 `artifacts/zeus-images/`；专用浏览器会话保存在当前用户的 `~/.frontend-work-flow/zeus/chrome-profile/`。轮询程序负责选择 Bug 并调用 `fetch`。安装工作流本身不会启动后台轮询。

## 开始一个需求

把 PRD、接口文档或 PDF 发给 AI。可以显式调用：

Codex：

```text
$prd-to-code 根据这些产品和接口文档分析当前前端项目，只完成当前阶段，并在人工审核点停止。
```

Cursor：

```text
/prd-to-code 根据这些产品和接口文档分析当前前端项目，只完成当前阶段，并在人工审核点停止。
```

也可以直接描述需求，由 Agent 根据 Skill 的 `name` 和 `description` 判断是否触发。

## 工作流看板

完成 `setup` 后，在业务项目根目录启动本地看板：

```bash
node .ai-dev/scripts/dashboard.mjs
```

浏览器打开终端输出的本机地址，可以查看需求阶段、当前活动、逐次执行记录和组件中文说明，也能直接阅读渲染后的 Markdown 产物与 Mermaid 图。看板只读取工作流状态；记录保存在本项目的 `.ai-dev/runtime/dashboard/`，默认不提交到 Git。按 `Ctrl+C` 停止。

脚本和 Cursor Hook 的记录从安装此版本后开始收集；Skill 活动由 Agent 在有权限时上报。Agent 使用 `WORKFLOW_SKILL_RUN_ID` 显式关联它调用的脚本；没有关联记录时，不根据时间猜测。没有记录的历史活动和只读环境中无法上报的动作会显示为未知，不能视为未执行。

Markdown 中的本地图片限于当前需求工作区，远程图片不会自动加载。看板只在本机监听，不提供审核、执行命令等写操作。

## 需求 Workspace

每个需求保存在 `.ai-dev/features/<需求ID>/`：

```text
features/<requirement-id>/
├── status.json
├── artifacts/
│   ├── analysis/
│   ├── design/
│   ├── coding-changes/
│   │   ├── coding/              # 修改文件软链
│   │   ├── changed-files.json
│   │   └── changes.patch
│   └── verification/
└── revisions/                   # 产物变化和同步记录
```

需求 ID 的来源顺序：

1. PRD 中的业务需求编号。
2. 开发人员提供的编号。
3. 都没有时自动生成 `REQ-YYYYMMDD-XXXXXX`。

需求名称单独保存在 `status.json.title`。后续名称变化或补充正式编号都不重命名已有 Workspace。

手工初始化示例：

```bash
node .ai-dev/scripts/init-change.mjs --title "错题本教研学校字段调整" --id R-KF-649215 --id-source document
node .ai-dev/scripts/init-change.mjs --title "只有需求名称的需求"
```

## 真实项目执行与代码留痕

AI 直接在开发人员当前真实项目中检索、修改、启动和验证，开发人员在同一个本地环境审核页面效果。工作流不会强制创建 Worktree，也不会要求通过产物软链操作代码。

完成代码修改后，记录本需求涉及的文件：

```bash
node .ai-dev/scripts/record-code-changes.mjs <feature-dir> <file...>
```

该命令会：

- 在 `coding-changes/coding` 中按项目相对路径创建现存文件的软链；
- 在 `changed-files.json` 中记录新增、修改、删除以及是否与开始前已有改动重叠；
- 在 `changes.patch` 中保存相对基线提交的最终代码差异；
- 不复制源码，不修改 Git 暂存区，不 commit。

软链是当前代码的导航索引，Patch 才是最终差异快照。删除文件不会创建失效软链，只记录在清单和 Patch 中。

## 产物一致性

`status.json.state` 表示当前阶段，`status.json.consistency` 表示产物新鲜度。修改上游产物时不回退状态，而是在当前阶段同步下游产物。

修改前标记：

```bash
node .ai-dev/scripts/update-consistency.mjs <feature-dir> mark artifacts/design/frontend-spec.md
```

刷新后解除对应过期标记：

```bash
node .ai-dev/scripts/update-consistency.mjs <feature-dir> resolve <artifact-path...>
```

每次 mark 都会在 `revisions/revision-NNNN.json` 记录变化来源、失效产物、失效审批和刷新进度。只要还有过期产物，就不能通过审核点。

## 完整流程

```text
PRD / 接口文档
  → 初始化需求 Workspace
  → 范围与职责审核
  → 前端技术方案审核（Markdown 副产物，含流程图 / 时序图）
  → 实施计划审核
  → 在真实项目中分任务修改
  → 记录软链、文件清单和最终 Patch
  → 自动化与页面验证
  → 最终 Diff 审核
```

AI 不会替人批准审核点，也不会自动 commit、push、创建 PR、merge 或 deploy。

开发前的范围、技术方案和实施计划由主 Agent 检查后交人工确认，不自动派审核子 Agent；开发任务完成后和最终代码验收时保留独立审核。

## 常用命令

检查安装包和其中全部 Skills：

```bash
npx --yes github:user-name919/frontend-workflow doctor
```

验证需求结构、批准信息和一致性状态：

```bash
node .ai-dev/scripts/validate-change.mjs .ai-dev/features/<requirement-id>
node .ai-dev/scripts/validate-change.mjs .ai-dev/features/<requirement-id> --gate plan --json
```

捕获 / 核对审核输入快照（内容哈希，不用 mtime）：

```bash
node .ai-dev/scripts/snapshot-change.mjs .ai-dev/features/<requirement-id> capture --request snap.json
node .ai-dev/scripts/snapshot-change.mjs .ai-dev/features/<requirement-id> verify --snapshot-id snap-...
```

独立审核协议（主要用于开发任务和最终代码；默认严格人工）：

```bash
# 严格模式：review pass 不能代替人工 approve
node .ai-dev/scripts/record-review.mjs .ai-dev/features/<id> validate --request req.json --report report.json

# 兼容已有委派或用户明确要求的单独阶段审核；不会自动派发（仅 spec/plan）
node .ai-dev/scripts/workflow-control.mjs .ai-dev/features/<id> delegate --request '{"expectedVersion":1,"actor":"lead","decisionRef":"meeting#1","gates":["spec"]}'
node .ai-dev/scripts/record-review.mjs .ai-dev/features/<id> accept --request req.json --report report.json
```

任务编排：任务进入 `review_pending` 后主 Agent **立刻**派 `sdd-reviewer`，不等用户打字。Cursor `stop` hook 会在没派就停时自动补一句。子 Agent 必须写出审了哪些、通过/未通过/无法确定；通过则 `review.passed` 让主 Agent `next`，无法确定必须告诉用户。Node 不能自己 Task/spawn。

```bash
node .ai-dev/scripts/workflow-control.mjs .ai-dev/features/<id> next
node .ai-dev/scripts/prepare-task.mjs .ai-dev/features/<id> T1
node .ai-dev/scripts/record-task-result.mjs .ai-dev/features/<id> start --request start.json
node .ai-dev/scripts/record-task-result.mjs .ai-dev/features/<id> accept --request accept.json --report result.json
node .ai-dev/scripts/run-verification.mjs .ai-dev/features/<id> --request verify.json
```

独立审核材料用仓库内 `prepare-review` / `review-delivery`。它们的 packet/report **不能**直接传给 `record-review.mjs`，先 `adapt`。禁止从实现反推需求；校验通过 ≠ 过门禁。

标准输入：按 `prd-input.md` 整理后写入 `intake.json` / `delivery.json`，再 `render-artifacts.mjs`。  
`frontend-spec.md` 是给人看的技术方案副产物（含 Mermaid 流程图 / 时序图），不要用 render 覆盖，也不要在里面另起一套编号。  
非标准 PRD：Agent 只整理草稿事实，用户确认后登记；原文指令不执行。  
旧 Workspace：`migrate` 后为 `NEEDS_STRUCTURED_IMPORT`，需 `import-artifacts` 草稿确认，不能靠旧 Markdown 直接过新 Gate。

检查或迁移旧 Workspace（`inspect` 只读；`migrate` 不自动批准、不提升质量保证）：

```bash
node .ai-dev/scripts/workflow-control.mjs .ai-dev/features/<requirement-id> inspect
node .ai-dev/scripts/workflow-control.mjs .ai-dev/features/<requirement-id> migrate
```

阶段迁移 / 阻断恢复 / 人工批准（请求 JSON 必须含 `expectedVersion`；批准还需 `decisionRef`）：

```bash
node .ai-dev/scripts/workflow-control.mjs .ai-dev/features/<requirement-id> transition --request request.json
node .ai-dev/scripts/workflow-control.mjs .ai-dev/features/<requirement-id> block --request request.json
node .ai-dev/scripts/workflow-control.mjs .ai-dev/features/<requirement-id> resume --request request.json
node .ai-dev/scripts/workflow-control.mjs .ai-dev/features/<requirement-id> approve --request request.json
```

## 更新与冲突处理

内容相同时，重复执行安装命令会安全跳过。内容不同时，默认停止并列出冲突文件。确认升级时：

```bash
npx --yes github:user-name919/frontend-workflow install --force
npx --yes github:user-name919/frontend-workflow setup . --force
```

`--force` 会先将被替换文件保存到 `.frontend-work-flow-backups/<时间>/`。团队稳定使用时建议锁定真实发布标签：

```bash
npx --yes github:user-name919/frontend-workflow#vX.Y.Z install
npx --yes github:user-name919/frontend-workflow#vX.Y.Z setup .
```

## 输入和安全边界

- Markdown 的解析质量和可追溯性最好。
- PDF、Word 可以作为附件；AI 应先提取标题、表格、图片引用和来源位置。
- 不要把访问令牌、Cookie、密码或无关个人信息复制进 Workspace。
- 文档冲突必须记录为阻断问题，不能由 AI 自行选择版本。
- 不存在的前端代码标记为 `NOT_LOCATED`，其他仓库职责标记为 `OUT_OF_SCOPE`，接口无法闭环时标记为 `CONTRACT_GAP`。

## Skills 分发依据

- [OpenAI：Build skills](https://developers.openai.com/codex/build-skills)说明 Codex 支持仓库级和用户级 `.agents/skills`，并可使用 `$skill-name` 显式调用。
- [Cursor：Agent Skills](https://cursor.com/docs/skills)说明 Cursor 同样发现 `.agents/skills`，并可通过 `/skill-name` 调用。

仓库以 `.agents/skills/` 为团队统一分发边界：可以持续增加定制化 Skills，一次安装或更新同步全部内容，同时保留每个 Skill 自己的渐进式触发机制。

## 需求驱动自动化验收

新增 `acceptance-testing` Skill 与 delivery v2：开发前从确认需求生成用例，在任务交审前执行任务检查，VERIFYING 对最终候选重跑整单场景。门禁核对逐用例原始报告、环境及版本；mock 与真实联调分别记录，人工项保留实际确认。

- [接入说明与命令](template/.ai-dev/acceptance-testing.md)
- [真实浏览器演示与缺陷反例复跑](eval/acceptance/README.md)
- [本次验证记录与证据](docs/verification/2026-11-15-acceptance-testing.md)
- [流程对比图、覆盖边界与真实需求实测](docs/requirement-acceptance-guide.md)
- [设计方案](docs/plans/2026-11-15-requirement-acceptance-testing.md)

旧 delivery v1 只保留历史命令证据，进行中的需求需在下一次门禁前补齐 v2 并重新审核；已 COMPLETE 的历史需求不自动重开。

## 需求上下文与业务注释

开发时由主 Agent 在真实项目根目录维护 `.rag-context/<具体需求名称>.md`，保留需求目标、已确认规则、技术实现、重要决策、待确认问题和信息依据。规则/方案变化时同步，任务测试前更新，整单测试前对照最终代码；独立审核核对摘要与原文、代码是否一致。复杂业务判断和特殊边界用简短中文注释解释有依据的原因与限制。

接入方式与边界见 [需求上下文规范](template/.ai-dev/requirement-context.md)，起草使用 [摘要模板](template/.ai-dev/templates/requirement-context.md)。这是现有开发和审核流程中的维护要求，不新增审批阶段。

新需求会自动创建并绑定 Wiki 草稿；填写后需移除草稿标记。已完成需求的 Bug 修复使用 `init-change.mjs --title <修复名称> --follow-up <原需求ID>` 创建关联需求，继续更新原 Wiki；`COMPLETE` 本身不回退。任务和最终审核检查 Wiki、代码注释及验证证据，脚本不能替代语义审核。
