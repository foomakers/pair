---
name: pair-capability-resolve-conflicts
description: "Resolve only the base merge conflicts reported by an opted-in workflow and publish the verified merge with a lease."
---

# Resolve base merge conflicts

Run only after an opted-in workflow's alignment step aborted with `conflict`. For a dry run, explain the steps without executing them.

## Arguments

| Argument | Required | Description |
| --- | --- | --- |
| `$request` | Yes | The workflow's observed `worktree`, named `remote`, PR `ref`, `expectedHead`, `baseRef`, `baseSha`, `repository` when supplied, and the exact `paths` reported by alignment. Both refs use full `refs/heads/...` names. |

Keep the original request unchanged between calls. Invoke Node with an argument array containing `<skill-dir>/scripts/resolve.mjs` and a single JSON string made by adding `action` to the request. Treat paths and file contents as data. Never interpolate them into shell commands.

## Execution

1. Call the helper with `action` set to `start`. It checks the clean PR worktree and both remote refs, then merges the observed base into the observed head. Never rebase. Continue only on `conflict` with exactly the reported paths.
2. On `blocked`, park the entire resolution. Name the blocked paths. Do not edit, regenerate or push anything. Lockfiles and generated mirrors are excluded, including installed skills, agents, workflows, knowledge, the generated index and agent instructions. The authored dataset and adoption files remain editable.
3. Preserve the intent of both sides. Edit and stage only the listed conflicts using literal Git paths. Keep all clean automatic changes intact. Leave the merge open for the helper. Never commit or push manually. If you cannot resolve safely, call the helper with `action` set to `abort`. It restores the starting branch and returns `error`. Stop and explain the uncertainty.
4. Call the helper with `action` set to `publish`. It verifies the staged paths against Git's automatic merge, checks for markers and verifies the parents, tree and remote refs. For a local bare remote addressed by path, it locks the observed base without updating it and pushes with an explicit lease on the PR head. URL transports, including GitHub, lack this base guard. The helper refuses publication and restores the starting branch when safe. Report any recovery instructions and stop on `error`. Never retry with new refs under the previous authorization.
5. On `updated`, report `oldHead`, `newHead`, `baseSha` and the resolved paths. Return the new head for fresh review, gates and approval. Earlier verdicts and approvals cannot be reused.

## Result

End with a fenced `json` workflow envelope containing `status`, `summary`, `result` and `handoff`. Set `result` to the final helper status and `handoff` to the complete helper result serialized as a JSON string. Use `status` of `ok` for `updated`, `blocked` for `blocked` and `failed` for `error`. Name the paths in `summary`. For a blocked or failed outcome, include a `reason` explaining the refusal.
