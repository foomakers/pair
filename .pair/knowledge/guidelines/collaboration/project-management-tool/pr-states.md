# PR State Flow — gate ≠ review

## Overview

A pull request moves through **three** pair states, and the state is never typed in by hand: it is the **synthesis** of signals that already exist on the code host.

```text
to-be-reviewed → ready-to-merge
               ↘ not-approved
```

| PR state | Meaning | Merge-enabling |
| --- | --- | --- |
| **to-be-reviewed** | The PR is open and not yet cleared: gates not green, review not submitted (or crashed), or a 🔴 PR still awaiting explicit human approval | No |
| **ready-to-merge** | Gates green **and** review approved **and** (at 🔴) explicit human approval recorded | Yes — a human or the delivery workflow's merge step performs the merge after its gates and approval |
| **not-approved** | The review verdict is CHANGES-REQUESTED — the findings route back to a human (the author) | No |

This document is the **one place** the PR state flow is defined. It is the pull-request companion to [canonical-states.md](canonical-states.md), which owns the five **work-item** macrostates: a PR in any of the three states above sits under the work item's `Review` macrostate; `Done` is produced by the merge, not by a PR state.

## Gate ≠ review

Two enforcers act on a PR, and they never blur:

| Enforcer | Nature | Produces | Judgment |
| --- | --- | --- | --- |
| **Gate** (CI checks) | deterministic, mechanical pass/fail | green / red checks | **zero judgment** — no opinions, no severity calls |
| **Review** (`/pair-process-review`) | judgment on the change | a verdict (APPROVED / CHANGES-REQUESTED) in the native code-host review | **zero mechanical checks** — it reads gate results, it never re-runs them |

**The gate is the first filter** (R5.4). Review runs at green gates; while any mechanical gate is red the review may still report findings, but it can produce **no merge-enabling verdict** — a red or failing gate **never** yields `ready-to-merge`, regardless of the judgment verdict. This ordering is what makes the two enforcers composable instead of competing: the gate answers "does it build and pass", the review answers "should it exist".

## Synthesis — state = f(gates, review, tier, explicit approval)

The synthesis is a table, not a heuristic. It is implemented once, in the shipped, provider-agnostic [`pr-state.sh`](../../../assets/pr-state.sh) (`resolve_pr_state`), so every consumer — `/pair-process-review`, `/pair-capability-publish-pr`, a code-host job — computes the same state from the same inputs.

| Gates | Review verdict | Tier | Explicit human approval | ⇒ PR state |
| --- | --- | --- | --- | --- |
| any | CHANGES-REQUESTED | any | any | `not-approved` |
| red / pending | any other | any | any | `to-be-reviewed` |
| green | pending / missing / crashed | any | any | `to-be-reviewed` |
| green | APPROVED | 🟢 / 🟡 | not required | `ready-to-merge` |
| green | APPROVED | 🔴 | absent | `to-be-reviewed` |
| green | APPROVED | 🔴 | present on current head | `ready-to-merge` |

- **Green gates AND an approved review ⇒ `ready-to-merge`** at 🟢/🟡; the same combination at 🔴 additionally needs the explicit approval row.
- **A `not-approved` state routes to a human** — the author addresses the findings and the review re-runs; no automation clears it.
- **Order-independent**: the synthesis is a pure function of the current signals, re-evaluated on every relevant event (new commit, check completion, review submission, label change). A review that lands before the gate finishes is not a special case — the next evaluation simply sees both.

### Per-tier requirements are read, never restated

Reviewer count, SLA, checklist depth, and whether explicit approval is required come from the **quality model** ([quality-model.md](../../quality-assurance/quality-model.md) §4, per-tier requirements table) through its `Argument > Adoption > KB default` cascade. This document copies **none** of those values — not even as an illustration: a project that overrides `tier.red.reviewers` or `tier.red.sla_days` in `tech/risk-matrix.md` changes them in exactly one place, and a restatement here would be the first thing to go stale. The only requirement this flow *names* is the one that changes the merge topology: at 🔴 (`risk:red`) the quality model demands an **explicit human approval** (D10), which the synthesis below consumes as its fourth input.

**How the pair review maps onto those requirements:** at 🟡 the **pair review satisfies** the tier's single **reviewer approval** — an approving `pair-review` verdict on green gates *is* that approval, and no additional human approval is demanded (so 🟡 differs from 🟢 in gate breadth and in the review being blocking, not in an extra approver). 🔴 is the only tier adding a requirement the review cannot meet by itself: an **explicit human approval** from a non-author account (D10).

The tier itself is read from the PR's `risk:*` label via [`tier-resolve.sh`](../../../assets/tier-resolve.sh) (`resolve_tier`). **This flow contains no classification criteria** (D18): it never inspects the diff, the code, file paths, or change size — grep-verifiable, in both the guideline and the evaluator. **Fail-safe: an untagged, unknown, or malformed tier is treated as 🔴 red** (consistent with the pre-merge gate's own fail-safe, [tier-aware-pipeline.md](../../infrastructure/cicd-strategy/tier-aware-pipeline.md)) — so a missing classification demands *more*, never less.

## Enforcement: required checks are the authority, labels are a view

Merge blocking is **mechanical**. Three required-check layers sit on the protected branch:

| Layer | Check | Required | Blocks when |
| --- | --- | --- | --- |
| Gate | the pre-merge pipeline's jobs (base, secret-scan, and the suites for the tier) | always | any job red, or a required suite missing |
| Review | **`pair-review`** — the check the review flow publishes on the head commit (on GitHub a **commit status**, which the agent's own token can write; the Checks API cannot — see the implementation guide) | always | conclusion is `failure` (CHANGES-REQUESTED) **or** still `pending`/absent (review never ran, crashed, or was skipped) |
| Explicit approval | **`pair-explicit-approval`** — a deterministic host job that verifies a human approval exists on the current head when the tier demands it: a **non-author approving review** (primary), or the **maintainer's approval token** on a single-account repository (fallback, see Edge cases) | always (auto-passes below 🔴) | tier is 🔴 (or untagged ⇒ 🔴) and neither a human approval nor a valid token is recorded on the current head |

Three properties of the explicit-approval layer are **host-agnostic invariants**, not GitHub trivia — an implementation that misses any one of them silently voids the 🔴 human-approval guarantee:

- **It runs from a trusted ref.** The job's code (and any shared projection it reads) comes from the **target branch**, never from the pull request's own tree. Otherwise the change under review can rewrite the check that authorizes it and self-grant the 🔴 approval — an authorization control defined by the thing it authorizes is not a control.
- **Its verdict is pinned to the head commit** the host's protection actually evaluates, on **every** re-evaluation — including the one triggered by the approval itself. A verdict recorded against any other commit leaves a 🔴 PR blocked *after* the human approves.
- **Its producer is pinned, and an interrupted evaluation leaves it blocking.** Hosts generally let *any* principal with write access publish *any* check/status name, so the protected branch must constrain **who** may satisfy the authorization context (on GitHub: `checks[].app_id`) — otherwise one API call by the authoring/reviewing agent satisfies the human gate. And because the previous verdict survives a crashed or cancelled evaluation, the job publishes a **pending** result before it starts resolving, so an interrupted re-evaluation blocks instead of leaving a stale `success` from a lower tier.

### What the two checks prove

The two layers are **not** equally strong, and conflating them is how the human-approval guarantee gets quietly lost:

| Check | Control type | Guarantee |
| --- | --- | --- |
| `pair-review` | **anti-accident** | A review that never ran, crashed, or was skipped leaves the context absent/pending, and the host blocks the merge. It is published with the same credentials the authoring/reviewing agent holds, so **it is forgeable by any principal with write access, by construction** — it proves "the review was not silently skipped", never "an independent party approved". |
| `pair-explicit-approval` | **authorization** | The 🔴 human approval is asserted by a deterministic job the pull request cannot modify, publishing a producer-pinned context — so the reviewing agent cannot grant it. Fully unforgeable only in the host's App/check-run form (see the implementation guide's residuals, and ADR-018 Option 4 — deferred, [#398](https://github.com/foomakers/pair/issues/398)). |

Because `pair-review` is a **required status check** (R5.7), the review **cannot be skipped**: a PR with no review check, a failed one, or one still pending is not mergeable on the code host — not by convention, but by branch protection. That is a guarantee about *skipping*, not about *identity*: the check does not prove who published the verdict. The identity half is `pair-explicit-approval`'s job at 🔴 (D10), which is why the flow keeps two checks instead of one (ADR-018).

**The `pr-state:*` label is a view, not the authority.** The flow keeps exactly one of `pr-state:to-be-reviewed` / `pr-state:ready-to-merge` / `pr-state:not-approved` on the PR so humans and `pair-next`-style automation can filter at a glance. A label is never the thing that permits a merge: editing or forging a label cannot enable a merge, because branch protection evaluates the required checks and ignores labels entirely. If a label and the checks ever disagree, the checks win and the next evaluation re-labels.

Because it is only a view, the label family is a **prerequisite, not a dependency**: hosts do not auto-create labels, so they are provisioned once per repository (implementation guide). A missing label family — or no label API at all — is **non-blocking**: the flow reports `pr-state label: not applied` and continues, since the required checks remain the merge authority.

Host mechanics — how the check run is published, the exact branch-protection payload, the `pair-explicit-approval` job — live in the code host's implementation guide (R2.12): [github-implementation.md](github-implementation.md) § "PR state flow — required checks & branch protection".

## Dedicated review identity (optional)

Everything above describes who *decides*. This section is about who **acts**: which credential executes the code-host writes the flow performs — the native review carrying the verdict, the `pair-review` publication, the audit comment.

By default there is no separate actor: the session token writes. Where that account also authored the pull request — the self-review case — the host rejects a native approve/request-changes and the verdict degrades to a comment-form review; where it did not, the native event is submitted as it always was. A project may instead provision a **dedicated review identity** (a code-host App installation, or a machine account). The flow then resolves **which credential acts** through the shipped, provider-agnostic [`review-identity.sh`](../../../assets/review-identity.sh) — the same "one executable projection" pattern as `pr-state.sh` — into exactly three modes:

| Mode | When | Behavior |
| --- | --- | --- |
| `session` | no identity configured — **the default** | Today's behavior, unchanged and unreported: session token, `pair-review` as a commit status, native verdict — comment-form only on a **self-authored** pull request, which is the one case the host rejects. Not an error, not a degradation. |
| `identity` | configured and usable — which includes being **mechanically excluded** from the 🔴 human-approval predicate (see below) | Host writes execute as the identity. A blocking verdict is a **native REQUEST_CHANGES** (the reviewer is not the author, so the host no longer rejects it); an approving verdict is a **native APPROVE only where the adoption-gated light row authorizes it**, and a comment-form review otherwise — so the identity never satisfies a host `required_approving_review_count` on the project's behalf by accident. Where the identity is an App the required check publishes through the host's check-run API instead of a commit status. Every action is attributable to the identity in the host's own records. |
| `halt` | configured but unusable — invalid credential, missing permission, unknown health | The flow **HALTs** with a pointer to the host guide's *Dedicated review identity* section. It **never** falls back to the session user: a review recorded against a human who did not perform it is worse than a stopped review, and is exactly the misattribution the identity exists to remove. **The HALT binds a phase that actually performs an identity host write** (the three above). A phase that would write nothing *as the identity* — e.g. PR publication where the project's `Review enforcement` is `disabled`, so no `pair-review` record is produced there — has no misattribution to prevent: it reports the identity as unusable with the same pointer and **continues**, so an enforcement-disabled project with a half-provisioned identity is not stopped from opening pull requests. |

**An identity approval never counts as the explicit human approval at 🔴** — and the exclusion is a **mechanism**, in two parts, because the two identity forms are two different account kinds:

| Identity form | Account type on the reviews API | What excludes it |
| --- | --- | --- |
| Host **App** installation | `"Bot"` | `human_approval_jq_filter`'s type clause (`user.type == "User"`). Automatic. |
| **Machine user** account | `"User"` — an ordinary user, indistinguishable by type | its **login**, via the filter's `.user.login != env.REVIEW_IDENTITY_LOGIN` clause. **Not automatic**: until that login is provisioned to the job evaluating the predicate, a machine account's approval satisfies the 🔴 gate exactly like a human's. |

`review_identity_exclusion_ok` (in [`review-identity.sh`](../../../assets/review-identity.sh)) is the check: a machine-user identity with no login provisioned is **not healthy**, so `resolve_identity_mode` yields `halt` and no review is written. **What it must be fed is the login READ BACK from the host's configuration store on this run** — the same store the predicate's job resolves the value from — never the acting agent's ambient environment variable of the same name. A login that exists only in the agent's shell makes the identity look healthy while the job's clause compares against the empty string, which matches every account: the exclusion is then inert in exactly the state the check exists to refuse. Adopting an identity does not relax D10 — a `risk:red` pull request still needs a second human account, and the two mechanisms stay side by side on purpose: the identity signs the ordinary review, a human signs the 🔴 one.

Per-host setup — which identity form, which permissions, where the credential lives — is the code host's concern and lives in its implementation guide (R2.12): [github-implementation.md](github-implementation.md) § "Dedicated review identity". The mechanism above names no host.

### Adoption-gated light auto-approval

One row, and it is inert unless a project turns it on. When **all four** hold — the project's adoption declares the `light` family in `## Tag Projection`, the pull request carries the `light` tag, the tier is **below 🔴**, and the synthesis is already `ready-to-merge` — the identity submits the approving review, so the pull request is mergeable with no human action. The evaluation is `light_auto_approve_allowed` in [`pr-state.sh`](../../../assets/pr-state.sh), a **sibling** of `resolve_pr_state`: the synthesis table above is unchanged, and this row consumes its output rather than adding to it.

- **Zero criteria** (D18). "Light" is read from a tag the classification produced upstream; nothing in this flow computes it, and nothing here inspects the change.
- **Adoption is the gate, the label is not.** A hand-applied `light` label on a project that declares no `light` projection triggers nothing — which is what contains the obvious abuse of mis-tagging a pull request to auto-approve it. **That containment is conditional, and the residual belongs here:** on a project that HAS declared the family, nothing verifies *who* applied the label, so applying `light` to a sub-🔴 pull request is itself a **merge-authorizing action** wherever the host requires an approving review. Declaring the family therefore means access-controlling the label — apply it from classification, restrict and audit manual application — and treating it as a permission, not a hint.
- **Most restrictive wins.** `light` on a 🔴 (or untagged, i.e. fail-safe 🔴) pull request is inert; light applies below red only.
- **Every action is audited.** Every identity review — the authorized approval, the approving verdict it did **not** authorize, and the block — writes a comment naming the tag, the declaration, the tier and the state, so the reason is reconstructable from the pull request alone. The `pr-state:*` label view stays in sync exactly as before; nothing about the label mechanics changes.
- **It is the only authority for an approving review the identity signs.** The row's result is an input to `identity_verdict_event`, so an approving verdict by the identity that it does not authorize is published as a **comment-form review**: the judgment is recorded in full, the `pair-review` check still carries its conclusion, and the state still synthesizes to `ready-to-merge` — what does not happen is the identity signing the host's required approval. Without that wiring the four conditions above would gate nothing, since any approving native review satisfies a host `required_approving_review_count >= 1` on its own.
- **Absent a declaration, the row does not exist as a behavior** — and the flow then behaves exactly as it does with no identity at all as far as approvals go. That is the state of every project that has not opted in.

## Edge cases

| Case | Behavior |
| --- | --- |
| **Tier raised after review started** (e.g. review raises 🟡 → 🔴) | Requirements are re-evaluated on the **new** tier: a raise to 🔴 **re-blocks** the merge until explicit human approval is recorded. The label-change event re-runs the gate and re-evaluates `pair-explicit-approval`; the state drops back to `to-be-reviewed`. Tiers are raise-only (D17), so re-evaluation never loosens a requirement. |
| **Review subagent crashes or times out** | The `pair-review` check stays `pending` (or is published as `failure` with the error) — merge stays **blocked**, never silently open. The flow posts a PR comment with the re-run command so a human can restart the review. |
| **Force-push after approval** | Checks and reviews are per head commit: the new head has no `pair-review` check, so the merge is **blocked** — fail-safe by construction. The re-run is **triggered, not automatic**: nothing host-side re-registers `pair-review` on `synchronize`, so a human (or `/pair-capability-publish-pr` / `/pair-process-review`, re-invoked) starts the review on the new head. A project that wants it automatic adds a `synchronize`-triggered job that re-registers `pair-review` as `pending` on every new head. Branch protection additionally sets `dismiss_stale_reviews`, and `pair-explicit-approval` pins the approval to the current head, so a human approval does not survive a rewrite either. |
| **Code host without a required-check API** | **Degraded mode**, documented rather than silently skipped: the flow still computes and labels the state and still posts the verdict in the native review, but enforcement becomes advisory. `/pair-capability-setup-gates` reports the degradation and points to the host's **manual** branch-protection setup steps in its implementation guide; the project is told, explicitly, that merge blocking is not mechanical until those steps are applied. |
| **PR with no `risk:*` label** | Treated as 🔴 (fail-safe): the widest gate matrix **and** explicit human approval are required. |
| **Self-authored PR** (solo maintainer) | The code host rejects APPROVE on your own PR, so the verdict is recorded as a review comment led by the verdict token (see `/pair-process-review`'s degradation). The `pair-review` check still carries the machine-readable conclusion, so enforcement is unaffected — 🟢 and 🟡 work normally. **At 🔴 the primary path is unavailable:** it asks for a non-author human approving review, and the author cannot supply one, so with that path alone a single-maintainer repository can reach no 🔴 `ready-to-merge` — it needs a **second human account**. The **approval token** ([#398](https://github.com/foomakers/pair/issues/398)) is the alternative satisfaction path for exactly that repository shape: the maintainer posts `/approve <head-sha>` on the PR and the job accepts it after resolving the actor **server-side** — a human account, not an app, whose **repository permission** is read back from the collaborators API as `admin`/`maintain`/`write` (the `author_association` is only a pre-filter: `MEMBER` means "in the owning org", not "has push access here") — and binding it to the current head. On a repository that has **not** declared itself single-human (`PAIR_SOLO_APPROVAL_TOKEN`, compared case-insensitively), the token additionally excludes the PR author, exactly as the review path does — and when the author's token is what that exclusion dropped, the published status says so and names the variable, instead of reporting "no token was posted" to the person who just posted one. See the [solo-maintainer token](github-implementation.md#the-solo-maintainer-approval-token-single-account-repositories) for the host mechanics. |
| **What the solo token means** | **Explicit human confirmation, not independent review.** On a single-account repository there is no second pair of eyes and the flow does not pretend there is: the token buys **deliberateness** (a distinct explicit act), an **audit trail** (who, when, on which head SHA) and **invalidation on change** (a force-push voids it, exactly like an approving review). It is **not forgery-resistant** while the agent runs on the maintainer's own credentials — host-side they are one actor — which becomes achievable only with a dedicated agent identity ([#218](https://github.com/foomakers/pair/issues/218)); ADR-018 § Amendment states this in those words. Where a second human exists, the **review path stays primary and preferred**: it is queried first and wins wherever an approval exists. It is not, however, unreachable there — before any review is submitted (the state of every 🔴 PR at open) a **non-author** write-level human's token also satisfies 🔴, with no approving review recorded in the Reviews tab. What the default rules out is the **self**-approval shortcut, not the token itself; ADR-018 § Decision records why the looser default was kept. And the tier **requirement** is untouched — quality-model §4 and D10 still demand explicit human approval at 🔴; this only adds a way to satisfy it. |

## Who does what

| Actor | Responsibility |
| --- | --- |
| `/pair-capability-publish-pr` | Creates the PR **without classification tags** (the review classifies it; untagged = fail-safe red until then), registers `pair-review` as **pending**, labels the PR `pr-state:to-be-reviewed`, and triggers the review in a clean-context subagent |
| `/pair-process-review` | Produces the judgment verdict in the native review, publishes the `pair-review` check conclusion (`review_check_conclusion`), computes the state (`resolve_pr_state`), swaps the `pr-state:*` label, and refuses to merge unless `merge_allowed` passes |
| `pair run delivery` | Runs the configured gate, approval and merge steps against the reviewed head |
| `/pair-process-implement` Phase 4 | The **other** merge path (the author re-invoked after an approving review): runs the *same* precondition as `/pair-process-review`'s — re-synthesize the current signals, `merge_allowed`, HALT otherwise — before merging. "At least one approval" is **not** the condition; a 🔴 PR with an approving verdict and no explicit human approval must not merge here either |
| **Dedicated review identity** (optional) | The **actor**, not a decider: executes the code-host writes `/pair-capability-publish-pr` and `/pair-process-review` perform — the native verdict, the `pair-review` publication, the audit comment — when one is configured. It signs an **approving** review only below 🔴 and only where adoption declares the `light` family; every other approving verdict stays a comment-form review. It never satisfies the 🔴 explicit human approval |
| `/pair-capability-setup-gates` | Wires `pair-review` + `pair-explicit-approval` as required checks on the protected branch alongside the gate jobs, or reports degraded mode |
| Code host | Enforces: blocks the merge button while any required check is red, pending, or absent |
| Human | Fixes findings, gives the explicit approval at 🔴, and presses merge wherever the workflow has no `merge` step |

## Related

- [canonical-states.md](canonical-states.md) — the five work-item macrostates (`Review` is the macrostate a PR lives under)
- [quality-model.md](../../quality-assurance/quality-model.md) — §3.2 fail-safe tier, §4 per-tier requirements (the single source of the thresholds this flow reads)
- [tier-aware-pipeline.md](../../infrastructure/cicd-strategy/tier-aware-pipeline.md) — the gate side of the flow (tags-only pre-merge pipeline, fail-safe red)
- [`pr-state.sh`](../../../assets/pr-state.sh) — the provider-agnostic synthesis evaluator (`resolve_pr_state`, `merge_allowed`, `explicit_approval_required`, `review_check_conclusion`, `human_approval_jq_filter`) plus the adoption-gated `light_auto_approve_allowed` row
- [`review-identity.sh`](../../../assets/review-identity.sh) — the provider-agnostic identity adapter, seven entry points: `review_identity_kind_ok` (the adoption value parsed, so a present-but-unparseable key HALTs instead of degrading to `none`), `resolve_identity_mode`, `review_identity_exclusion_ok` (the checked 🔴 precondition — omit it from a host adapter and a bot-user identity with no `REVIEW_IDENTITY_LOGIN` resolves to `identity` and can sign the 🔴 approval), `review_identity_health` (the runtime source of the `healthy` flag: this run's artifact-free probes, folded together with the exclusion check — the setup-time probes leave artifacts and cannot answer it), `identity_verdict_event`, `pair_review_publication_mode`, `identity_audit_comment`
- [`tier-resolve.sh`](../../../assets/tier-resolve.sh) — the provider-agnostic, tags-only tier resolver
- [code-review-template.md](../templates/code-review-template.md) — the verdict-first review body whose verdict this flow consumes
- [github-implementation.md](github-implementation.md) — GitHub check-run + branch-protection mechanics for the two pair checks

## After merge

A merged PR carries none of the three states. The merge stage removes every `pr-state:*` label after the host confirms the merge, reads back their absence and reports an unconfirmed cleanup as `merged, closure unfinished` (idempotent retry). A state writer re-invoked on a merged PR clears, never restores.

### Explicit adopted review waiver (#953)

The default strict red-tier synthesis is unchanged. A narrowly scoped repository waiver is eligible only when the **trusted code-host PR base commit** contains one unambiguous canonical `Review enforcement: disabled` declaration and one `tier.red.explicit-approval: false` override in the adopted files, and a positive host read confirms the target branch is unprotected (classic protection explicitly absent, branch metadata unprotected, applicable rules empty). A proposed edit to adoption cannot authorize its own merge or remove the dedicated review identity exclusion. Inactive Markdown comments and fenced examples are not declarations; conflicting or malformed active lines fail closed. Missing, malformed, conflicting, unsupported or unreadable policy retains the strict default, as does a stronger host rule. A configured bot-user on the trusted base without its verified exclusion login cannot satisfy human approval.

Use the workflow helper's read-only `pr-state.mjs synthesize --pr <n> --sha <head> --verdict <verdict> --repo <owner/repo> --tier <tier> --gates <pass|fail|pending> --repo-root <checkout>`. It evaluates current PR/head/base, host CI and actual authorized approval signals through the canonical `pr-state.sh` evaluator. Re-run at the merge boundary. `pair-review` is a technical verdict; the derived state requires green gates and the independently resolved approval policy. The waiver is not a human approval, never authorizes a native self-approval or light auto-approval, and does not bypass a declared workflow approval step or host protection. Explicit human approval and solo token verification remain head-bound.

The four-argument shell helper remains strict for existing integrations. The optional fifth/sixth inputs are the trusted base SHA and positively verified host policy; use the host-fact command rather than proposing an unverified policy string.
