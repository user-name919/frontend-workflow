# 宿主适配

Node 不调度模型。主智能体编写产物并实施代码，只有**审核者**需要宿主创建新的独立上下文。

## Cursor

随包提供的 `template/.ai-dev/host-capabilities.json` 已设置 `freshContextDispatch=supported`。

实施任务或最终交付的 `next` 返回 `dispatch_reviewer` 时，调用 Cursor 的 **Task** 工具，指定 `subagent_type: sdd-reviewer`，定义见 `.cursor/agents/sdd-reviewer.md`。提示词格式见 `dispatch-reviewer.md`。不要粘贴实施者的调试对话。`scope`、`spec`、`plan` 由主智能体校验材料并提交人工审批，无需审核子智能体。

除非用户明确要求，否则不要把生成或实施任务交给子智能体。禁止在当前上下文自审并声称完成独立审核。

## Codex

沿用相同的工作流脚本和技能，使用 Codex 自身的派发方式。

- 当前版本支持启动自定义智能体时，使用 `.codex/agents/sdd-reviewer.toml`（见 `dispatch-reviewer.md`）。
- 如果启动时无法指定自定义智能体，另开**全新** Codex 会话，使用 `$review-delivery` 和已封存的审核包完成独立审核。仅在当前会话改换身份无效。
- 只有实际启动了独立审核者或已交给新会话时，才可设置 `freshContextDispatch=supported`。

## 其他宿主

宿主无法创建独立审核上下文，且无人另开会话时，将 `features.freshContextDispatch` 设为 `unsupported`，导出审核包。这是受限环境下的备用方案。
