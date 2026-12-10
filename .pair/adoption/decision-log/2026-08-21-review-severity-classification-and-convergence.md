# Decision: Review severity is capped by trigger plausibility, and Minor blocks merge

## Date

2026-08-21

## Status

Active

## Category

Process Decision

## Context

PR #442 (story #225) took 11 independent-review rounds to converge. Rounds 1-2 fixed genuine
functional defects; rounds 3-10 found **0 further Critical/Major** but kept producing Minor
findings, each fixed under an ad hoc instruction to resolve all Minors before merge. Each fix (a
test helper, an assertion) became new surface for the next "be maximally adversarial" round,
hardened against hypothetical edits nobody had a reason to make. Round 11, capped to
genuine-defect-only, returned 0 findings on the same code.

The project default until then was the `TECH DEBT` verdict of
`.pair/knowledge/how-to/11-how-to-code-review.md` ("Only minor issues, tracked as debt → Approve
PR, create debt items"), Minor being optional ("consider" in `code-review-template.md`). It was
overridden mid-session without changing what counted as Minor.

## Decision

Two changes, shipped together — mandatory Minor (1) without a tighter Minor bar (2) reproduces
the loop:

1. **Minor findings block merge, same as Major — the `TECH DEBT` verdict is retired.**
   `code-review-template.md`'s verdict line drops `TECH-DEBT`; `11-how-to-code-review.md`'s
   Review Decisions table drops the `TECH DEBT` row. A `pair-reviewer` `APPROVED` requires 0 open
   Critical, Major, **or** Minor findings: no PR merges with a known, filed, unaddressed Minor, and
   "Minor-optional or Minor-mandatory" is no longer a per-reviewer judgment call.

2. **Severity is capped by how a finding is reached, not by what it would do.** Two tests, applied
   at find-time (by the reviewer, before filing), not at merge-time (by relaxing what already got
   filed):
   - **Realistic-trigger test**: if reproducing the finding requires a contrived edit or input
     nobody has a reason to make — an unmotivated reorder, wrapping code in a construct that does
     not exist today, an adversarial input to a script nothing untrusted feeds — the finding is a
     **Question**, never Critical/Major/Minor, regardless of the severity of the consequence if it
     did happen.
   - **Deliverable vs. test-infrastructure test**: a bug in the shipped code/docs/config is
     Critical/Major/Minor per the normal bar. A robustness gap in a helper that exists only to
     scope a *test's own* assertion is Minor only if a realistic edit to the file it reads would
     hit it; otherwise it is a Question.

## Alternatives Considered

- **Keep `TECH DEBT` as the default, escalate to mandatory-Minor by explicit instruction per
  review**: rejected — the status quo that caused the incident: a per-session override with no
  severity-tightening.
- **Cap total review rounds at a fixed number (e.g. 3)**: rejected as the primary fix — it stops
  the loop but can miss a late-round genuine defect (round 8's `run-format.sh` `mktemp`
  exit-code-contract bug). Classifying at find-time keeps reviewing possible without incentivizing
  invented findings.
- **Leave Minor optional (`consider`) and only tighten the realistic-trigger test**: rejected — a
  "tracked as debt" Minor is debt nobody circles back to; with the tightened bar, mandatory-Minor
  no longer implies unbounded rounds.

## Consequences

- Reviewers apply the two classification tests *before* filing: more discipline in the reviewing
  step, fewer total rounds — fewer contrived scenarios get filed as blocking findings.
- Not retroactive: PRs and historical reviews that used the `TECH DEBT` verdict are not reopened.

## Adoption Impact

- `.pair/knowledge/guidelines/collaboration/templates/code-review-template.md` — verdict line
  drops `TECH-DEBT`; "Findings by severity" section relabels Minor as must-fix and adds the two
  classification tests as an inline comment.
- `.pair/knowledge/how-to/11-how-to-code-review.md` — Review Decisions table drops the `TECH DEBT`
  row and adds a "Convergence" subsection stating both changes.
- `packages/knowledge-hub/src/conformance/code-review-verdict-first.test.ts` (and any conformance
  test asserting the template's verdict enum) — the accepted-verdict set is
  `APPROVED | CHANGES-REQUESTED` only; `TECH-DEBT` is no longer a recognized verdict token.
