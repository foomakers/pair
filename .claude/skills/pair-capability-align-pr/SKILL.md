---
name: pair-capability-align-pr
description: "Align a clean PR worktree with its observed base using a lease-protected publication."
---

# Align PR

## Arguments

| Argument | Required | Description |
| --- | --- | --- |
| `$request` | Yes | JSON-serialized helper request with `worktree`, `remote`, `ref`, `expectedHead`, `baseRef`, and `baseSha`; include `repository` when supplied by the workflow. Passed as the helper's single positional argument. |

## Execution

Invoke Node directly with an argument array: executable `node`, arguments `<skill-dir>/scripts/align.mjs` and the JSON-serialized request. If using a shell, place the serialized request in the `request` variable without evaluating its contents, then run `node <skill-dir>/scripts/align.mjs "$request"`. Never interpolate request data into shell command text. Provide `worktree`, `remote`, `ref`, `expectedHead`, `baseRef`, and `baseSha`; pass the authoritative `repository` when supplied by the workflow. Both refs are full `refs/heads/...` names; the SHAs are the observed commits. The worktree must be clean and checked out at the PR ref and expected head. The helper verifies both remote refs, fetches the base, merges it, and publishes with an atomic lease on the PR ref.

The single JSON result is `unchanged` with `head`, `updated` with `oldHead`, `newHead`, and `baseSha`, `conflict` with `paths`, or `error` with `reason`. Stop on conflict or error. Conflicts are aborted; a rejected push restores the starting head when the worktree remains safe to restore. Never resolve conflicts or retry against a changed head without fresh authorization and evidence. An updated head requires fresh review and checks.

End with a fenced `json` workflow envelope containing `status`, `summary`, `result`, and `handoff`. Set `result` to the helper's status. Set `status` to `ok` for unchanged or updated, and `status` to `failed` for conflict or error. Put the complete helper result as a JSON string in `handoff` so downstream steps and operators retain the evidence.
