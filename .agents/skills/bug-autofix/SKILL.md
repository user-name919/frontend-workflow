---
name: bug-autofix
description: Fix bugs assigned to the developer in the company bug tracker. Use when asked to fix "my bugs", to continue or rework a specific bug such as "继续处理 BUG-255625", to check what the background bug auto-fix loop has done, or to set up, start, or stop the local bug polling loop that analyzes each bug, fixes it in a dedicated worktree, commits locally, and notifies the owner through Yach.
---

# Bug Autofix

State lives in `~/.frontend-work-flow/` (override: `FRONTEND_WORK_FLOW_HOME`), never in a chat session, so any tool can pick up any bug.

- `config.json`: work code, notify target, agent priority, `productId → repositories`.
- `bugs/ledger.json`: status of every bug already seen. Never reprocess a bug the ledger marks as handled unless the user asks.
- `bugs/BUG-<id>/`: `bug.json`, `notes.md`, `report.md`, `result.json`, `evidence/`.
- `wiki/index.md` and `wiki/<repo>.md`: generated record of every bug and how to run each repository. Only edit below `## 人工备注`; everything above is regenerated.
- `worktrees/<repo>/`: dedicated worktree on branch `autofix/<base>`; one commit per bug.

Read `~/.frontend-work-flow/runtime/playbook.md` completely before touching a bug. If it is missing, run `npx --yes github:user-name919/frontend-workflow bugfix run-once` once to install the runtime.

## Requests

- **Set up**: if `config.json` has no `workCode`, ask the user for it and run `frontend-work-flow bugfix config --work-code <工号>`. Map each product with `bugfix add-repo --product <productId>` inside the repository. Then `bugfix start`.
- **Fix my bugs now**: run `frontend-work-flow bugfix run-once`. It fetches, deduplicates against the ledger, and processes bugs one at a time.
- **Continue BUG-<id>**: follow the playbook's 人工接手 section. Work in that bug's worktree, append to `notes.md`, and commit only when the user agrees.
- **What happened**: `frontend-work-flow bugfix status`, then read the relevant `report.md`.

Never push, merge, or change the bug's status in the tracker; the owner verifies and closes it.
