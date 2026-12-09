# Team constitution

## Scope discipline

- Implement only behavior owned by the current repository.
- Classify backend processing, database work, external systems, and other repositories as separate ownership.
- Do not invent product behavior to close document gaps.

## Evidence

- Preserve a source pointer for every material requirement.
- Distinguish written requirements, user confirmations, code evidence, and inference.
- Escalate conflicts and contract gaps before implementation.
- `frontend-spec.md` is the developer-facing tech scheme byproduct of intake/delivery. Write mermaid flow and sequence diagrams; do not treat those diagrams as the ID ledger.

## Changes

- Preserve existing and unrelated changes in the developer's real project.
- Make the smallest coherent change that satisfies approved requirements.
- Match current architecture and style unless an approved plan explicitly changes them.

## Verification

- Maintain the requirement's `.rag-context/<具体需求名称>.md` under the real project following `.ai-dev/requirement-context.md`; retain confirmed sources and unresolved questions, and compare the summary against final code before feature verification.
- Add concise Chinese comments at changed core business entry points and non-obvious branches or boundaries, explaining responsibilities and verified reasons. If no comment is appropriate, explain the affected files and why in review. Avoid line-by-line narration and unsupported product explanations; update obsolete comments within the changed scope.

- Define acceptance evidence before implementation.
- Prefer executable checks over model self-assessment.
- Record commands, results, failures, and unverified items.

## Human authority

- Default `policy.mode` is `strict`: a human approves scope, spec, plan, and final.
- `scope` and `final` are **never** delegated to automated or independent-review auto-release.
- For a single feature, a human may explicitly authorize `delegated-review` for `spec` and/or `plan` only via `workflow-control.mjs delegate`, with a real `decisionRef`. Independent review pass is recorded under `status.reviews`, and must **not** forge `approvals.*.approvedBy`.
- The agent must not edit human approval records on behalf of a human.
- Commit, merge, push, deploy, and external writes require explicit authorization.
- The main agent writes artifacts and code. A reviewer sub-agent may **release a task** when confirmed acceptance is met (`review-authority.md`). That is not a `scope`/`final` approval and does not forge `approvals.*.approvedBy`.
- Execution defects and missing gatherable evidence go back to the main agent. Product, ownership, and contract gaps go to a human. Host dispatch follows `coordinator.md`. When Task / sub-agent tools exist, use them for review. `assisted` is only the fallback when a fresh reviewer context cannot be spawned.
- `prepare-review` / `review-delivery` contract success is not a workflow gate and must be adapted before `record-review`.

## Bug autofix track

- The local bug auto-fix loop (`bug-autofix` skill) runs unattended. Within it, editing code in the dedicated `autofix/*` worktree, committing there locally, and notifying the bug owner through Yach are pre-authorized.
- Human review happens after the notification: the owner verifies the commit and closes the bug.
- Push, merge, PR, deploy, and changing the bug's status remain human-only.
- A fix needs code evidence of the root cause. Without it, report instead of changing code.
