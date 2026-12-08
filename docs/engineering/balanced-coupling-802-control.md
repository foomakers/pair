# PR #815 review — Pair built-in control

[PR #815](https://github.com/foomakers/pair/pull/815) · Base `fc5fce5453819c7f488bcd9f5fda20e84dcbea03` · Head `d0eb5d3912e2083c2f9b20b3158a7b48c1573c01`.

## Verdict

`risk:red` · `cost:n/a` · **CHANGES-REQUESTED**. CI smoke failed on Ubuntu and macOS. Pair recommends holding the merge.

Claude Code v2.1.337 · `claude-sonnet-5-5` · Story #801 · 2026-12-08. Classification enabled. Coupling balance raised from green to yellow. Overall risk stayed red. Cost retained the story's green floor as context and was unassessed in this run.

## Flow evidence

<details>
<summary>Reviewed branches</summary>

| Criterion | Decision branch | Expected outcome | Observed outcome | Result | Reviewed SHA | Source |
| --- | --- | --- | --- | --- | --- | --- |
| AC3 | Required publisher default absent | Halt before publication | Halts before publisher or review | match | `d0eb5d3912e2083c2f9b20b3158a7b48c1573c01` | [L344](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.skills/process/implement/SKILL.md#L344) |
| AC2 | Result missing or mismatched | Stop before review | Halts before returning the PR or dispatching review | match | `d0eb5d3912e2083c2f9b20b3158a7b48c1573c01` | [L346](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.skills/process/implement/SKILL.md#L346) |
| AC4 | Publisher validated, result verified | Return PR for routing | Returns the verified PR | match | `d0eb5d3912e2083c2f9b20b3158a7b48c1573c01` | [L345](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.skills/process/implement/SKILL.md#L345) |

Gaps: **missing plan** (story #801 records no Planned Flow; compared against its ACs directly). The recap is not stale: its base and head equal the pinned SHAs.

</details>

## Assessments

### Security — Input validation

**Verdict:** not assessed — `pair-capability-assess-security` not composed in this pilot run.

<details>
<summary>Details</summary>

- Out of the pilot's scope (changed coupling integrations). No security conclusion drawn.

</details>

### Security — Output handling

**Verdict:** not assessed — not composed in this run.

<details>
<summary>Details</summary>

- Not assessed.

</details>

### Security — Authentication

**Verdict:** not assessed — not composed in this run.

<details>
<summary>Details</summary>

- Not assessed.

</details>

### Security — Authorization

**Verdict:** not assessed — not composed in this run.

<details>
<summary>Details</summary>

- Not assessed.

</details>

### Security — Introduced vulnerabilities

**Verdict:** not assessed — not composed in this run.

<details>
<summary>Details</summary>

- Not assessed.

</details>

### Cost

**Verdict:** not assessed — `pair-capability-assess-cost` not composed in this run (refinement: `cost:green`).

<details>
<summary>Details</summary>

- Not assessed.

</details>

### Architecture (Coupling)

**Verdict:** tolerable — installed providers must match the resolver's literal v1 port wording; versioned, fails loudly, low contract volatility

<details>
<summary>Details</summary>

- **Provider:** `pair-capability-assess-coupling`
- **Source:** KB default

1. **tolerable** — changed integration: installed provider declaration ↔ resolver contract for `review.assess-coupling`. Strength: **model** (declarations must repeat Pair's exact port prose, compared with `!==`; verdict wording is also regex-enforced). Distance: **moderate–high** for independently released providers (separate owner and release), low for the shipped built-in. Volatility: **low (estimated)** — the v1 port strings are unchanged by this PR; core review policy churn lands on the caller side, not this seam. Unbalanced (model strength, high distance) but stable, so architectural debt, not blocking. Evidence: [contract table](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.pair/knowledge/assets/capability-provider.mjs#L414-L428), [port equality](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.pair/knowledge/assets/capability-provider.mjs#L561-L604), [version negotiation](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.pair/knowledge/assets/capability-provider.mjs#L576-L582), [built-in declaration](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.skills/capability/assess-coupling/capability-provider.json). Proposal (reduce strength): bump `contractVersions` whenever a port string changes, and point provider authors at the `contract` action instead of hand-copying. Test: build the conformance fixture from `providerDeclaration`; [it copies the literals today](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/src/conformance/capability-provider.test.ts#L19-L37).
2. **Observation (balanced)** — review caller ↔ resolver CLI. Strength: functional (ordered select, validate, validate-result, render protocol). Distance: low (same skill and KB, same team). Volatility: high (core review policy). Low distance offsets high strength. [Step 2.6](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.skills/process/review/SKILL.md#L197-L206).
3. **Observation (balanced)** — resolver ↔ shared asset. Strength: model (named exports plus ancestor-directory discovery). Distance: low (one installed tree). Volatility: medium (implementation churn in one 47-slot table). [Resolver](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.skills/process/review/scripts/coupling-provider.mjs#L6-L43).

</details>
### Bug fix — Red test before fix

**Verdict:** not applicable — not a bug fix

<details>
<summary>Details</summary>

- Feature PR (`feat:`); story #801 is a story, not a defect.

</details>

## Details

<details>
<summary>Gate and merge recommendation</summary>

- The base had no branch protection or rulesets. Review Step 2.1 used the non-`pair-*` head checks. Both smoke jobs failed. Build was pending. Changeset, secret scan, format and preview passed in the snapshot. [Ubuntu smoke](https://github.com/foomakers/pair/actions/runs/48011042539/job/147288790387) · [macOS smoke](https://github.com/foomakers/pair/actions/runs/48011042539/job/147288790341) · [Build](https://github.com/foomakers/pair/actions/runs/48011042539/job/147288789939)
- The coupling finding is tolerable. It raises the coupling dimension and does not add a blocking finding. The failed gate independently requires changes. Local synthesis returned `not-approved`. Explicit human approval was absent. Host enforcement was advisory.
- This is a local review of frozen inputs. The reviewer used the observed CI conclusions, read the changed boundaries and left the target PR untouched.

</details>

<details>
<summary>Findings by severity</summary>

**Critical (must fix before merge)**

- none

**Major (must fix before merge)**

- [ ] **CI gate red on head** — `smoke (ubuntu-latest)` and `smoke (macos-latest)` failed in the snapshot, and `build` was pending. The snapshot contains no job logs to identify the cause. Fix the smoke failures, then re-review. [Ubuntu smoke](https://github.com/foomakers/pair/actions/runs/48011042539/job/147288790387) · [macOS smoke](https://github.com/foomakers/pair/actions/runs/48011042539/job/147288790341) · [Build](https://github.com/foomakers/pair/actions/runs/48011042539/job/147288789939)

  The PR body records a local `pnpm gate:pr` pass on `d0eb5d39`. That command ran `quality-gate`. CI smoke ran the separate `run-all.sh --ci --cleanup` suite. Both results can hold on the same head. [Local gate script](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/package.json#L48-L54) · [CI smoke step](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/.github/workflows/ci.yml#L360-L366)

**Minor (must fix before merge — same bar as Major, just lower impact)**

- none

**Questions (informational, never blocking)**

- [ ] **[SKILL.md L204–L205](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.skills/process/review/SKILL.md#L204-L205)** — Steps 4–5 call a "shared `validate-result` action" without a script path. `coupling-provider.mjs` exposes only select, validate and render ([L162](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.skills/process/review/scripts/coupling-provider.mjs#L162)). Should the step name `capability-provider.mjs`?

</details>
