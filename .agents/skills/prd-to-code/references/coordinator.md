# Coordinator protocol

The Node scripts compute the next action and persist records. They do **not** call a model.

This host Agent is the **main agent**: it writes analysis/spec/plan and it changes code. It checks the pre-code materials and presents them for human approval without dispatching a reviewer. A **reviewer sub-agent** checks implementation tasks and the final code delivery. See `review-authority.md` for who may release, who returns to the main agent, and who goes to a human.

## Mode

- `autonomous-in-host`: the host can spawn a **fresh reviewer** context. In Cursor this is the Task / sub-agent tool. Use it for review, not for writing the implementation.
- `assisted`: only when a fresh reviewer context cannot be spawned. Export the packet. Renaming the current speaker is not independence.

## Loop (T1–T4)

1. `workflow-control.mjs <feature> next`. For a new bugfix against a `COMPLETE` feature, pass a request file containing `{"intent":"bugfix"}`; on `start_follow_up`, initialize a new feature with `--follow-up <completed-id>` and continue with its original Wiki. Do not mutate or reopen the completed feature.
2. If the action is generate / implement / repair / collect evidence: **do it here**. For an explicitly requested bugfix in an active feature, call `prepare-task.mjs` with `--bugfix`; reviewer-returned `repairing` tasks are classified automatically.
3. If the action is `dispatch_reviewer` for a task or final code delivery: prepare the packet, **announce** that a review sub-agent is starting, then Task/spawn `sdd-reviewer` immediately. Do not wait for the user. Node does not spawn it; a Cursor stop hook may inject one follow-up if you stop first.
4. Persist. On task `pass`, the sub-agent has released that task; start the next one. Do not self-review.
5. Stop on `await_human`, `blocked`, or `complete`.

The reviewer never edits business code and never dispatches the next implementer.

For task/final verification, follow `.ai-dev/acceptance-review.md`: announce the trigger point, actual environment and business scenarios, relay failures/blockers and finish with a readable result table and local report links. Show business test results before the review verdict; a run ID or `pass` alone is not a user-facing acceptance summary. If browser tests are scheduled for a later integration task, say so while reporting current lint/inspection results.

## Action map

| next type | Who | Persist with |
| --- | --- | --- |
| generate_analysis / generate_spec / generate_plan | Main agent | `workflow-control transition` |
| start_follow_up | Main agent initializes a linked bugfix feature | `init-change.mjs --follow-up <completed-id>` |
| dispatch_implementer / repair | Main agent + `implementer.md` + `prepare-task.mjs` | `record-task-result start` then `accept` |
| dispatch_reviewer | Fresh sub-agent + **review-delivery** + `review-authority.md` | `record-review adapt`, then `decide`, then `accept` if the workflow report validates |
| verify | Main agent via `run-verification.mjs` with delivery v2 scope/checkId | Current per-case records, acceptance-results.json and verification.md |
| await_human / blocked / complete | Stop | Human `approve` / `resume` / done |

After `decide`:

| `escalateTo` | Main agent does |
| --- | --- |
| `none` / `review.passed` | Show `summary.md`. Accept. Run `next`. |
| `main` / `review.returned` | Show why it failed. Fix or gather evidence. Do not ask the user. Re-review. |
| `human` / `review.needs_human` | **Tell the user** the reason. Do not invent the product rule. |

## What still needs a human

- `scope` and `final` always need a human `approve`.
- `spec` and `plan` need a human `approve` unless this feature was explicitly `delegate`d.
- The normal pre-code path does not prepare independent review packets or dispatch sub-agents, including after stale materials are refreshed. Existing delegated decisions remain supported; delegation does not automatically start a reviewer.
- Do not forge `approvals.*.approvedBy`.
- Do not commit, push, open a PR, merge, or deploy unless the user asks.

## Review adapter (required)

```bash
node .ai-dev/scripts/record-review.mjs <feature> adapt --request request.json --packet sealed-packet.json --report delivery-report.json
node .ai-dev/scripts/record-review.mjs <feature> decide --request request.json --report workflow-report.json
```

- Contract `ok` is not gate authorization.
- `adapt` never sets `approvals.*.approvedBy`.
- `self_check` cannot be stored as an independent pass.

## Recovery

If a task is `running` with no accepted result, `inspect`, confirm the main agent's edit has stopped, then `recover` with `confirmWorkerStopped: true`.
