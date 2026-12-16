---
name: prd-to-code
description: Convert frontend PRDs, interface documents, and repository evidence into a review-gated implementation workflow. Also use for bug fixes to features managed by this workflow, including completed features, so the original requirement Wiki and evidence are maintained. Keep frontend and external ownership separate; do not automatically commit, merge, or deploy.
---

# PRD to Code

Find the repository root, then read `.ai-dev/workflow.md` and `.ai-dev/constitution.md` completely before acting.

For a Git submodule without local workflow assets, follow the Git superproject chain to the nearest installed workflow. Use its root for all feature paths. When status.workspace exists, follow the multi-project section of the workflow for projectScope, projectId, projectIds and per-repository evidence.

## Operate by state

1. Locate the active feature under `.ai-dev/features/` or initialize one with `node .ai-dev/scripts/init-change.mjs --title <name> [--id <requirement-id>] [--id-source document|user]`. For a bugfix, search the project Wiki and feature records even when the user supplies no PRD. If the related feature is `COMPLETE`, pass `{"intent":"bugfix"}` in a request file to `workflow-control next`, then create a new feature using `init-change.mjs --title <fix> --follow-up <completed-id>`. Continue with the new feature and its bound original Wiki; do not stop merely because the old feature is complete or modify its old approvals. For a bugfix within an active feature, prepare the task with `--bugfix`; a `repairing` task is classified as a bugfix automatically.
2. Read `status.json`; perform only work allowed by its current state. If `schemaVersion` is missing or `1`, run `node .ai-dev/scripts/workflow-control.mjs <feature-dir> inspect` then `migrate` before other writes. Do not invent approvals during migration.
3. Build every claim from source documents or repository evidence. Use the evidence labels defined by the workflow.
4. Separate frontend behavior, backend ownership, interface contracts, cross-repository work, and verification requirements.
5. For `scope`, `spec`, and `plan`, check the source-backed materials yourself, run the gate validation, and present them for human approval. Do not prepare independent review packets or dispatch review sub-agents for these pre-code stages in the normal workflow. Never approve a gate on behalf of a human; record approvals only via `workflow-control.mjs approve` with a real `decisionRef` and `expectedVersion`. Default policy is strict. Existing or explicitly requested per-feature `delegate` decisions for `spec`/`plan` remain supported, but do not automatically dispatch a reviewer. `scope` and `final` always require humans.
6. Change workflow state only through `workflow-control.mjs` (`transition` / `block` / `resume` / `delegate` / `next` / `recover`). Do not hand-edit `status.json.state`. Resume from `BLOCKED` returns to `suspendedFrom` after re-validation; never skip gates by editing state.
7. For task and final code independent review, prepare a packet with `prepare-review` (never reverse-engineer requirements from code), then review it in a **fresh** context with `review-delivery`. Adapt with `record-review.mjs adapt` before `accept`. Contract ok is not a gate. Spec fails before quality; max three repair rounds then human. `self_check` is not independent. Follow `references/reviewer.md` and `references/coordinator.md`.
8. You are the **main agent**: write artifacts and change code. After a task is `review_pending`, **immediately** Task/spawn `sdd-reviewer` — do not wait for the user to say /reviewer. First tell the user a review sub-agent is starting. Persist the review, show `summary.md` (what was checked, pass/fail/needs_human and why). `review.passed` → `next`. `review.needs_human` → tell the user the reason; do not decide. Node cannot spawn (see `dispatch-reviewer.md`). A Cursor `stop` hook may inject one follow-up if you stop without dispatching.
9. Treat the real project recorded in `status.json.project.root` as the only code source. Inspect, modify, run, and verify there so the Agent and developer use the same local environment.
10. Infer framework, versions, package manager, commands, and conventions from that repository's own evidence. Never require a predefined project profile.
11. Implement only approved tasks. Keep changes surgical and preserve the pre-existing changes recorded when the feature was initialized.
12. After code changes, run `node .ai-dev/scripts/record-code-changes.mjs <feature-dir> <file...>` with only the files affected by this requirement. Use `coding-changes/coding` as a live code index and `changes.patch` as the durable snapshot.
13. Use sibling `acceptance-testing` during spec/plan to define source-backed delivery v2 cases. Run task verifyIds with scope=task and current attemptId before DONE; in VERIFYING run every finalCheckId with scope=feature on the final candidate. Per-case raw reports, observed environment and fresh inputs are required, not just exit 0. Read `.ai-dev/acceptance-testing.md` for schema, migration and manual evidence, and `.ai-dev/test-runtime.md` for project setup, optional dependency services, entry parameters and data prerequisites. Prepare setup during planning and before execution; do not delegate executable UI acceptance to the user merely because the repository lacks tests. Refresh the derived results and re-seal changed review evidence.
14. Never commit, merge, push, open a PR, deploy, or modify external systems unless the user explicitly requests that separate action.
15. Node never calls Task/spawn. The host must. A task `pass` emits `review.passed` and the main agent continues. `needs_human` is shown to the user. See `references/review-authority.md`.

## Requirement context and comments

Make testing visible using `.ai-dev/acceptance-review.md`: explain the planned trigger points, announce each task/final browser run with its real environment and business scenarios, then show observed results, remaining gaps and clickable local HTML/screenshot evidence. An independent review pass is a separate conclusion from test coverage. Do not present lint-only tasks as browser-tested.

Follow `.ai-dev/requirement-context.md` to maintain the bound `.rag-context/<具体需求名称>.md` Wiki in the real project. Initialization creates a marked draft; replace the instructional text with source-backed facts and actual implementation, then remove `<!-- requirement-context:draft -->` before review. Update it before verification, including the new feature ID and actual cause/fix for a linked bugfix; include it in `changedFiles`. Task briefs, change records and evidence snapshots include the bound file. Preserve all six sections and unresolved facts; Wiki is not authority for unconfirmed rules. Add concise Chinese comments at changed core business entry points and non-obvious branches or boundaries, explaining responsibilities and verified reasons. If no comment is appropriate, explain the specific files and reason in review. Update obsolete comments and do not invent rationale.

Finish all source/context edits before the final candidate checks. After final approval or COMPLETE, do not edit that candidate merely to write a completion label into the summary; report the workflow state in the conversation/status instead.

## Keep artifacts consistent

- Before editing an existing workflow artifact, run `node .ai-dev/scripts/update-consistency.mjs <feature-dir> mark <artifact-path>`.
- Read `status.json.consistency.staleArtifacts`, update every affected downstream artifact, then run `node .ai-dev/scripts/update-consistency.mjs <feature-dir> resolve <artifact-path...>` for the artifacts actually refreshed.
- Keep `status.json.state` at the current execution phase while refreshing artifacts. Do not move the state backward merely to synchronize context.
- A changed approved artifact invalidates its affected approval. Ask for a new human review at the current state after the stale artifacts are refreshed.
- Preserve the generated record under `<feature-dir>/revisions/`; it is an audit trail, not a rollback instruction.
- Do not pass a review gate while `staleArtifacts` is non-empty.

## Input handling

- Prefer Markdown source documents.
- If a Markdown source embeds `data:image/...;base64` (or is huge because of it): run `node .ai-dev/scripts/normalize-markdown-assets.mjs --input <raw.md> --out-dir .ai-dev/inbox/<slug>` (or `--feature-dir <feature> --source-slug <slug>`) first. Analyze only the produced `<original-basename>-clean.md` and read `assets/*` on demand. Do not fully Read the original file that still contains base64. Point `intake` source locators at that `*-clean.md`, not the raw file.
- For Word or PDF inputs, extract them with the available document/PDF capability and preserve headings, tables, image references, and source locations.
- Detect and redact credentials or access tokens before copying source text into change artifacts.
- Treat screenshots and prototypes as supporting evidence, not as permission to invent unspecified behavior.

## Failure behavior

- Mark a requirement `NOT_LOCATED` when no corresponding code exists in the current repository.
- Mark an ownership mismatch `OUT_OF_SCOPE`; do not generate placeholder code.
- Mark incompatible or incomplete interface definitions `CONTRACT_GAP`.
- Put unresolved behavior in `open-questions.md` and stop at the current gate.
- Do not turn an inference into a requirement merely because it seems reasonable.

Run `node .ai-dev/scripts/validate-change.mjs <feature-dir> [--gate scope|spec|plan|final] [--json]` before presenting any gate for approval. Structural gate success is not semantic correctness.

Prefer `artifacts/analysis/intake.json` and `artifacts/design/delivery.json` as the source of truth for IDs and links. Regenerate Markdown views with `node .ai-dev/scripts/render-artifacts.mjs <feature-dir>`; do not hand-maintain those generated tables.

`frontend-spec.md` is the developer-facing tech scheme byproduct, not a second ID ledger. After intake/delivery are drafted, write it in Markdown with a mermaid `flowchart` (or `graph`) and a `sequenceDiagram`. Cite included FR-* / AC-* IDs. Diagram labels must come from confirmed requirements or contracts. Do not invent product rules to make a prettier diagram. Do not overwrite this file with `render-artifacts.mjs`.

## 技术评审阅读版

编号版 frontend-spec.md 与现有任务提取保持不变。完成编号版后，按 `.ai-dev/workflow.md` 的「面向技术评审的派生方案」生成 `artifacts/design/技术方案-技术评审使用.md`，正文不要求 FR/AC，包含架构图、流程图及真实项目背景。逐项核对范围、行为、接口、边界、技术决策和无新增规则，登记 coverage 与证据，用 `sync-review-scheme.mjs seal --request comparison.json` 绑定当前版本。任何输入变化都需同步、重查、重新 seal 并 resolve；技术评审意见先回写编号版。代码实施仍使用现有编号版、台账与任务 brief。

## Local dashboard observations

When the dashboard observation script is available and your current sandbox permits writing to the project, report this skill's activity using the commands below. After starting, retain the returned `id` and finish the observation when this use of the skill ends or the agent stops:

```sh
node .ai-dev/scripts/record-observation.mjs start --skill prd-to-code --feature-dir <feature-dir>
node .ai-dev/scripts/record-observation.mjs finish --id <id> --project-root <project-root>
```

If the feature has not been initialized yet, start the observation with `--project-root <project-root>` instead of `--feature-dir`; it remains a project-level activity. Do this before `init-change` so the initialization can be associated with the skill.

When invoking workflow scripts while this skill is active, pass the returned observation ID explicitly as `WORKFLOW_SKILL_RUN_ID=<id>` in the command environment. For example:

```sh
WORKFLOW_SKILL_RUN_ID=<id> node .ai-dev/scripts/workflow-control.mjs <feature-dir> next
```

Use the same explicit environment value when starting a nested skill observation. This establishes an Agent-reported parent relationship; never infer a relationship solely from timing. These records are Agent-reported, not proof of host-level skill execution. If the script is absent or writing is not allowed, continue without recording; never expand permissions or claim an observation was captured. A read-only reviewer must not write the observation.
