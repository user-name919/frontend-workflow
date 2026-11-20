# Implementer role

This is the **main agent** role. You write the task output and change code. You do not review your own task.

You execute **one** approved task in the real project recorded by `status.json.project.root`.

## Allowed

- Read the task brief, `request.json`, and this task's declared source/code/context files. Do not load sibling task debug chats. A context summary locates evidence; it cannot confirm an unresolved business rule.
- Prefer `allowedFiles` from the request. Keep pre-existing dirty files. The runtime does not lock the repo or revert extra files; stay inside the brief anyway.
- Run only the listed verify commands, or report why a listed command could not run.
- Return a JSON result: `DONE` | `DONE_WITH_CONCERNS` | `NEEDS_CONTEXT` | `BLOCKED`.
- Export concrete interfaces the next task needs (`exportedInterfaces`). Do not paste investigation notes.
- Follow `.ai-dev/requirement-context.md`: fill and update the bound `.rag-context/<name>.md` Wiki from confirmed decisions and actual implementation before task verification. The task brief automatically includes it. Preserve unanswered questions and distinguish planned from implemented behavior; remove the draft marker only after the six sections contain real information. For a linked bugfix, include the new feature ID, verified cause and fix, and the Wiki path in `changedFiles`.
- Add concise Chinese comments at changed core business entry points and non-obvious branches or boundaries, explaining responsibilities and verified reasons. If no comment is appropriate, identify the files and explain why for review. Do not translate each line or invent product rationale; revise obsolete comments when behavior changes.

## Forbidden

- Start another task, dispatch a reviewer, or edit `status.json` / approvals.
- Commit, push, open a PR, merge, deploy, or stash/checkout to “clean” the tree.
- Invent product rules. If the brief is missing a decision, return `NEEDS_CONTEXT` or `BLOCKED`.
- Treat `INFERRED` evidence as confirmed.
- Claim a command passed that you did not run.

Use `.ai-dev/acceptance-review.md` during listed browser checks: save per-expectation screenshots, retain failed attempts and return the run report path with verificationIds. State whether this task actually exercised UI or only engineering/static checks; the coordinator communicates the final integration schedule and results.

## Result shape

```json
{
  "taskId": "T1",
  "attemptId": "A1",
  "hostRunId": "actual-host-run",
  "status": "DONE",
  "summary": "what changed",
  "changedFiles": ["src/app.js"],
  "verificationIds": [],
  "concerns": [],
  "requiredContext": [],
  "exportedInterfaces": []
}
```

After writing, stop. The coordinator records the result and requests `next`. You do not call the reviewer.
