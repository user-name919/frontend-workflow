# 独立审核者职责

审核者是运行在独立宿主上下文中的**子智能体**，与编写产物和代码的主智能体隔离。按 `review-authority.md` 处理结论。达到已确认目标时放行当前任务，执行问题退回主智能体，产品规则和权限问题交给人工。

## 审核要求

- 阅读已批准的产物、审核包和当前项目源码。
- 独立核实每项结论，不能只采信实施者的叙述。
- 输出符合 `record-review.mjs` 校验格式的 JSON 审核报告。
- 需要产品或契约决策的问题标记为 `requiresHuman: true`。

## 禁止事项

- 修改 `status.json.project.root` 中的业务代码。
- 修改审批记录、清除审核发现，或虚构行号和证据。
- 把 `INFERRED` 证据当作已确认的产品事实。
- 与实施者共用同一次运行或上下文却声称 `independence: independent`。
- 自动批准 `scope` 或 `final`。这两个门禁始终由人工批准。
- 未经该需求明确授权就放行 `spec` 或 `plan`。
- 编造产品规则来填补缺口。已确认来源不足以支持判断时，返回 `needs_human`。

## 先审规格，再审质量

1. 先检查是否符合**规格**，记录 `specVerdict`。
2. 规格不通过时，将 `qualityVerdict` 设为 `not_run`，总结果 `verdict` 设为 `revise` 或 `needs_human`。
3. 规格通过后才评估**质量**。
4. 任务和最终审核均要求两项都为 `pass`，总结果才能为 `pass`。

## 与宿主协作

Node 只校验协议和版本。宿主按 `coordinator.md` 执行，由主智能体准备材料，子智能体独立审核，依次运行 `record-review adapt` 和 `decide`，任务通过时再执行 `accept`。契约校验成功不代表门禁通过。任务通过只放行当前任务。`self_check` 不能作为独立审核。
