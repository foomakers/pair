# PR #815 review — Installed Balanced Coupling

[PR #815](https://github.com/foomakers/pair/pull/815) · Base `fc5fce5453819c7f488bcd9f5fda20e84dcbea03` · Head `d0eb5d3912e2083c2f9b20b3158a7b48c1573c01`.

## Verdict

`risk:red` · `cost:n/a` · **CHANGES-REQUESTED**. CI smoke failed on Ubuntu and macOS. Pair recommends holding the merge.

Claude Code v2.1.337 · `claude-sonnet-5-5` · Story #801 · 2026-12-08. Classification enabled. Coupling balance raised from green to yellow. Overall risk stayed red. Cost retained the story's green floor as context and was unassessed in this run.

## Flow evidence

<details>
<summary>Reviewed branches</summary>

| Criterion | Decision branch | Expected | Observed | Result | Reviewed SHA | Source |
| --- | --- | --- | --- | --- | --- | --- |
| AC3 | Required publisher default absent | Implementation halts before publication | Halts, names slot and remedy | match | d0eb5d3912e2083c2f9b20b3158a7b48c1573c01 | [SKILL.md#L344](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.skills/process/implement/SKILL.md#L344) |
| AC2 | Publisher validated | Invoke with checkpoint | Invoked with `$story`, `$handoff`, `$boundary` | match | same | [L345](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.skills/process/implement/SKILL.md#L345) |
| AC2 | Result missing or mismatched | Halt before review | Halts; otherwise returns the PR | match | same | [L346](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.skills/process/implement/SKILL.md#L346) |

Gap: **missing plan**. The story records no Planned Flow, so I compared the acceptance criteria directly with the diff. The recap's base and head equal the pinned pair.

</details>

## Assessments

### Security — Input validation

**Verdict:** not assessed — `assess-security` not composed this run.

<details>
<summary>Details</summary>

- Manual read only: binding and result inputs are validated before use ([asset L526–L710](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.pair/knowledge/assets/capability-provider.mjs#L526-L710)). No finding.

</details>

### Security — Output handling

**Verdict:** not assessed — not composed this run.

<details>
<summary>Details</summary>

- Diagnostics are plain text. No finding from the manual read.

</details>

### Security — Authentication

**Verdict:** not assessed — not composed this run.

<details>
<summary>Details</summary>

- No authentication path is touched.

</details>

### Security — Authorization

**Verdict:** not assessed — not composed this run.

<details>
<summary>Details</summary>

- The invocation convention states a provider result "cannot grant an approval or change a gate". Gates stay with the process.

</details>

### Security — Introduced vulnerabilities

**Verdict:** not assessed — none seen in manual read.

<details>
<summary>Details</summary>

- Not a security verdict. The resolver does no fetch, install or shell interpolation.

</details>

### Cost

**Verdict:** `cost:n/a` — `assess-cost` not composed; story floor `cost:green`.

<details>
<summary>Details</summary>

- No metered-call signal seen in the diff.

</details>

### Architecture (Coupling)

**Verdict:** tolerable — shared contract shapes are matched as exact prose, so a wording edit breaks separately released provider declarations; stable v1 and fail-closed diagnostics keep it non-blocking

<details>
<summary>Details</summary>

- **Provider:** `modularity:review`
- **Source:** project adoption

**C-1 — slot contract prose is the compatibility key**

- **Changed integration:** shared resolver contract table ↔ provider declarations (built-in `pair-capability-assess-coupling`, installed `modularity:review`), called from review Step 2.6.
- **Severity:** tolerable (Question, non-blocking).
- **Strength:** contract coupling, made brittle. Every declaration must repeat the shape sentences byte-for-byte (`!==`), and the wording has no version of its own.
- **Distance:** low for the built-in (same CLI/KB, same team). High for `modularity:review` (separate plugin, own release).
- **Volatility:** low for these v1 shapes, which this PR leaves unchanged. Contract evolution is expected as the 47 slots onboard. Core review policy changes live in `findings` content, not in the shapes.
- **Evidence:**
  - [contract table L414–L428](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.pair/knowledge/assets/capability-provider.mjs#L414-L428)
  - [exact-equality check L561–L574](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.pair/knowledge/assets/capability-provider.mjs#L561-L574)
  - [built-in declaration L1–L14](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/packages/knowledge-hub/dataset/.skills/capability/assess-coupling/capability-provider.json#L1-L14)
  - plugin declaration `plugin/skills/review/capability-provider.json` (outside the PR repo)
- **Limit:** a grep of `packages` found no test tying the built-in JSON to the asset table. Other test paths were not searched.

</details>
### Bug fix — Red test before fix

**Verdict:** not applicable — not a bug fix.

<details>
<summary>Details</summary>

- Feature PR; no test-first obligation.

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

**Critical** — none.

**Major (must fix before merge)**

- [ ] **M-1 — CI `smoke` red on Ubuntu and macOS (head d0eb5d3).** The snapshot contains no job logs to identify the cause. Fix the smoke failures, then re-run. `build` was pending.

  The PR body records a local `pnpm gate:pr` pass on `d0eb5d39`. That command ran `quality-gate`. CI smoke ran the separate `run-all.sh --ci --cleanup` suite. Both results can hold on the same head. [Local gate script](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/package.json#L48-L54) · [CI smoke step](https://github.com/foomakers/pair/blob/d0eb5d3912e2083c2f9b20b3158a7b48c1573c01/.github/workflows/ci.yml#L360-L366)

**Minor** — none.

**Questions (informational, never blocking)**

- [ ] **C-1** — see Architecture (Coupling). Consider a drift test between the declarations and the asset, or a versioned shape id.

</details>
