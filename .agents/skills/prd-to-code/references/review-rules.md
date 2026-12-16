# 审核规则清单

每个审核请求都列出必查规则的编号。报告必须为每条必查规则提供检查结果。

## 范围 (`gate=scope`)

| ruleId | 检查要点 |
| --- | --- |
| SCOPE-SOURCES | 范围内需求引用的来源可追溯，使用时可访问 |
| SCOPE-OWNERSHIP | 明确前端、后端和跨仓库工作的职责归属 |
| SCOPE-CONFLICTS | 已处理影响范围确认的冲突和阻塞问题 |

## 规格 (`gate=spec`)

| ruleId | 检查要点 |
| --- | --- |
| SPEC-OBSERVABLE | 描述可观察的行为，避免用实现细节代替规格 |
| SPEC-BOUNDARIES | 覆盖失败、空数据和加载中的边界情况 |
| SPEC-ACCEPTANCE | 范围内每项需求都有验收场景 |
| SPEC-DIAGRAMS | 开发技术方案包含 Mermaid 流程图和时序图，且与引用的编号一致 |

## 计划 (`gate=plan`)

| ruleId | 检查要点 |
| --- | --- |
| PLAN-LOCATE | 已在真实项目中定位相关文件和代码符号 |
| PLAN-SCOPE | 任务限定在已批准的范围内，排除项未被列为任务 |
| PLAN-DEPS | 任务依赖关系与验证命令相互匹配 |

## 任务 (`gate=task`)

| ruleId | 检查要点 |
| --- | --- |
| SPEC-COVERAGE | 改动满足关联需求和验收标准，需求上下文反映当前已确认规则与实际实现 |
| NO-EXTRA-SCOPE | 没有无法解释的额外行为 |
| CODE-QUALITY | 直接检查改动过的核心业务入口和难懂的分支。简短中文注释应说明职责和有依据的原因。列出位置或具体解释无需注释的理由。缺少必要注释要退回修复，不能编造原因或保留过时解释 |
| TEST-EVIDENCE | 有验证证据，或已明确说明缺口 |

## 最终交付 (`gate=final`)

| ruleId | 检查要点 |
| --- | --- |
| FINAL-INTEGRATION | 从整个需求的代码差异确认跨任务集成有效 |
| FINAL-TRACE | 交付文件、需求上下文和验收证据与 delivery.json 及已确认的原始来源一致 |
| FINAL-QUALITY | 整体代码质量与验证结果可接受。已直接核对最终 Wiki、代码和注释的一致性并提供证据，或具体说明无需注释的理由 |
| FINAL-HUMAN-ITEMS | 列出仍需人工判断的事项，不得擅自关闭 |
