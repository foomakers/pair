# ADR-043: Workflow selection and resume semantics

## Status

Accepted

## Date

2026-12-14

## Context

Story #830. `select.filter.status` picked cards and also gated resume: an interrupted card sits in `In Progress` or `Review` while `delivery` selects `Ready`, so it ended `not-applicable`. Crash-orphaned `running` runs and transient stops needed a manual `--status`, `--restart` or a cloned workflow. Relates to ADR-037 (escalation).

## Decision

- The select filter only picks new cards. An unfinished run of the same workflow and card resumes whatever the card's status. A Done or closed card is not resumed.
- A workflow batch resumes unfinished runs first: Review, In Progress, Ready, Draft. `--no-resume` skips them and selects new cards only. One run exists per workflow and card, so "most recent" is that run.
- A run left `running` by a crash is interrupted and resumes.
- Resume policy by stop reason lives in the engine (`engine/auto-resume.ts`), never in YAML:
  - retried: host timeout, `fact-unreadable`, `card-not-found`, `result-not-confirmed`, `invalid-result`, `no-result`;
  - `engine-credits-exhausted`: parked for a fixed 30 minute cool-off, then retried;
  - stays stopped: `needs-decision`, `blocked`, `loop-max`, repeated `gate-failed` and any other reason. A stopped approval is resumed only to re-read its answers and parks again without one. `--more-rounds` is an explicit grant and bypasses the policy.
- The retry budget is per step, default 2, persisted in `state.json` as `autoResumes`. When spent, the run parks with the original reason.
- The policy applies to the batch pickup. `--card` is an explicit human request and always resumes.

## Consequences

No cloned workflows or widened filters. Auto-retry cost is bounded by 2 retries per step. The 30 minute cool-off is a constant; change it in one place if credits top-ups need faster polling.
