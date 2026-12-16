# 主智能体协调流程

Node 脚本计算下一步并保存记录，不调用模型。宿主当前会话中的**主智能体**负责编写分析、规格、计划和代码。开发前由它核对材料并提交人工审批，不派审核者。**审核子智能体**检查实施任务和最终代码交付。放行、退回和转人工的权限见 `review-authority.md`。

## 运行模式

- `autonomous-in-host` 表示宿主能为审核者创建独立的新上下文。Cursor 使用 Task 或子智能体工具执行审核，实施工作仍由主智能体完成。
- `assisted` 仅用于无法创建独立审核上下文时。导出审核包供独立审核。在当前会话里改称审核者无法保证独立性。

## 任务循环（T1 至 T4）

1. 运行 `workflow-control.mjs <feature> next`。修复 `COMPLETE` 需求的缺陷时，传入含 `{"intent":"bugfix"}` 的请求文件。收到 `start_follow_up` 后，用 `--follow-up <completed-id>` 初始化关联的新需求，沿用原 Wiki 继续处理。禁止修改或重开已完成的需求。
2. 生成、实施、返修和收集证据都由**主智能体在当前会话执行**。用户明确要求修复进行中需求的缺陷时，调用 `prepare-task.mjs` 并传入 `--bugfix`。审核退回的 `repairing` 任务自动分类。
3. 任务或最终交付返回 `dispatch_reviewer` 时，准备审核包，**先通知用户**审核子智能体即将启动，再立即通过 Task/spawn 调用 `sdd-reviewer`。不等用户指令。Node 不会启动子智能体。若派发前就停止，Cursor 的 stop 钩子可能追加一次提醒。
4. 保存审核结果。任务 `pass` 表示审核子智能体已放行当前任务，可开始下一项。禁止自审。
5. 遇到 `await_human`、`blocked` 或 `complete` 时停止。

审核者不修改业务代码，也不派发下一项实施任务。

任务和最终验证均遵循 `.ai-dev/acceptance-review.md`。先说明触发时机、实际环境和业务场景，及时告知失败或阻塞原因，结束时给出结果表和本地报告链接。先展示业务测试结果，再展示审核结论。只有运行编号或 `pass` 不足以说明验收情况。如果浏览器测试安排在后续集成任务，汇报当前静态检查或材料检查时要说明安排。

## 下一步与记录方式

| `next` 返回类型 | 执行者与动作 | 记录方式 |
| --- | --- | --- |
| generate_analysis / generate_spec / generate_plan | 主智能体生成分析、规格或计划 | `workflow-control transition` |
| start_follow_up | 主智能体初始化关联的缺陷修复需求 | `init-change.mjs --follow-up <completed-id>` |
| dispatch_implementer / repair | 主智能体按 `implementer.md` 和 `prepare-task.mjs` 实施或返修 | 先 `record-task-result start`，再 `accept` |
| dispatch_reviewer | 新上下文中的子智能体按 **review-delivery** 和 `review-authority.md` 审核 | 依次执行 `record-review adapt`、`decide`，工作流报告校验通过后再 `accept` |
| verify | 主智能体通过 `run-verification.mjs` 传入 delivery v2 的 scope 和 checkId | 保存当前各用例记录、acceptance-results.json 和 verification.md |
| await_human / blocked / complete | 停止执行 | 等待人工 `approve`、`resume` 或结束 |

执行 `decide` 后，按返回结果处理。

| `escalateTo` 与事件 | 主智能体的动作 |
| --- | --- |
| `none` / `review.passed` | 展示 `summary.md`，接收结果并执行 `next`。 |
| `main` / `review.returned` | 说明失败原因，直接修复或补证并再次送审，无需询问用户。 |
| `human` / `review.needs_human` | **告知用户原因**，不得编造产品规则。 |

## 需要人工处理的事项

- `scope` 和 `final` 始终需要人工 `approve`。
- `spec` 和 `plan` 默认需要人工 `approve`，除非该需求已明确执行 `delegate`。
- 常规开发前流程不准备独立审核包，也不派子智能体，刷新过期材料后同样如此。已有授权仍有效，授权不会自动启动审核者。
- 禁止伪造 `approvals.*.approvedBy`。
- 未经用户要求，不得提交、推送、发起合并请求、合并或部署。

## 审核结果适配（必做）

```bash
node .ai-dev/scripts/record-review.mjs <feature> adapt --request request.json --packet sealed-packet.json --report delivery-report.json
node .ai-dev/scripts/record-review.mjs <feature> decide --request request.json --report workflow-report.json
```

- 契约校验返回 `ok` 不代表门禁授权。
- `adapt` 不会设置 `approvals.*.approvedBy`。
- 不得把 `self_check` 记录为独立审核通过。

## 恢复中断的任务

如果任务处于 `running` 且尚未接收结果，先执行 `inspect`，确认主智能体已经停止编辑，再用 `confirmWorkerStopped: true` 执行 `recover`。
