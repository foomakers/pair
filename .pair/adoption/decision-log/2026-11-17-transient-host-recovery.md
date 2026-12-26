# Decision: transient host recovery parks the cycle

## Date

2026-11-17

## Status

Active

## Category

Process Decision

## Context

Story #601: a short host outage could end an unattended `pair run` after a stage wrote work.

## Decision

- Read-only host calls retry transient transport, rate-limit and 5xx failures at most four times, with 1/2/4-second backoff and a 30-second total bound. A `Retry-After` delay applies only when it fits that bound. Permanent failures do not retry.
- Mutations never replay from a failed response alone. Marker-keyed comments and head-pinned merges accept a successful read-back of the same identity; an absent or ambiguous read-back parks the cycle.
- Exhaustion records one `autoRecoveryRounds` round and immediately parks `awaiting-human` with a resume token. It does not repeat the exhausted read in the same run. The durable resolver decides the next step on re-run; story budgets stay unchanged.
- Retry diagnostics name the operation, attempt and outcome; exhausted errors retain the transport cause without copying host stderr into the audit.

2026-12-24, [#923](https://github.com/foomakers/pair/issues/923): the 30-second bound is the default for workflow host commands. A workflow configuration may set `host-command-timeout-seconds` from 1 to 300 seconds. The runner uses the configured bound for the subprocess and the adapter retry deadline. Named PM operation limits stay fixed.

## Consequences

Re-run `pair run --card <card>` after host recovery. The existing worktree and stage artifacts remain available to the resolver.

If the host is unavailable before the current PR branch can be verified and a worktree already exists, stop without spending a recovery round. Once the host returns, re-run the card so the resolver can verify ownership and continue. A missing worktree does not prevent the normal resumable host park.
