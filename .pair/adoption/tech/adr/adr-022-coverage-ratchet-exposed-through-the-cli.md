# ADR-022: The coverage-baseline ratchet is EXPOSED through the published CLI, not ported to a shipped shell asset

## Status

Accepted (amended 2026-08-25 — Option 4 distribution reversed to a generated KB asset by [ADR-023](adr-023-coverage-ratchet-ships-as-a-generated-kb-asset.md))

## Date

2026-08-24 (amended 2026-08-25)

## Context

- Amended by ADR-023: distribution mechanism (Option 4) reversed; the single-tested-module invariant and the Option 1 rejection stand.
- Story #372 (PR #405) shipped the coverage-baseline **ratchet** (opt-in commit-back half of the coverage guardrail) and documented it in the adopter-facing KB: nested `Coverage baseline commit-back` flag, push-not-PR trigger, bot-PR landing, `COVERAGE_RATCHET_TOKEN` credential.
- The capability was **pair-internal**: logic in `packages/knowledge-hub/src/tools/coverage-baseline-ratchet.ts`, runnable only via `pnpm --filter @pair/knowledge-hub coverage:ratchet` (a workspace filter in pair's monorepo). `/pair-capability-setup-gates` never asked about the flag nor emitted a step, so an adopter writing `Coverage baseline commit-back: enabled` got a **silent no-op**. #405 closed the honesty gap by stating the pair-internal scope; story #409 closes the capability gap, and this decision is its gate (#409/T-1).
- The other half of the guardrail, [`coverage-gate.sh`](../../../knowledge/assets/coverage-gate.sh), ships as a **provider-agnostic shell asset** alongside `tier-resolve.sh`, `pr-state.sh`, `pr-tree-resolve.sh`. The ratchet was the only unreachable member, making "port it into the family" the obvious-looking answer.
- Two adoption records constrain it in opposite directions:
  - ADL [2026-07-13-gate-tooling-code-in-tested-modules.md](../../decision-log/2026-07-13-gate-tooling-code-in-tested-modules.md): gate/tooling logic worth testing lives in an importable module, white-box unit-tested; scripts are thin entrypoints, **never** unit-tested. ADL [2026-07-30-coverage-ratchet-pr-not-push.md](../../decision-log/2026-07-30-coverage-ratchet-pr-not-push.md) applied it to this capability, rejecting persistence in the shell gate: "its logic belongs in a tested module, not in the shell asset".
  - ADL [2026-08-13-tree-resolution-ships-as-an-executable-asset.md](../../decision-log/2026-08-13-tree-resolution-ships-as-an-executable-asset.md): shared CI machinery ships as an executable shell asset verified by the smoke suite, because shell asserted as *text* is shell nobody ran.
- The ratchet holds ~85 unit-asserted properties, several silent when wrong: the two-slot `GIT_CONFIG_*` reset making git send exactly ONE `Authorization` header, the transient `--force-with-lease` refspec, whole-subject anchoring of the merge-commit loop guard, the never-clobber check against **both** the base branch and the open ratchet branch.
- The story's business rule fixes the shape: **one implementation, not two** — adopter's step and pair's own step run the same logic ("a ported copy is a drift source").

## Options Considered

### Option 1: Port the ratchet to `.pair/knowledge/assets/coverage-ratchet.sh` and delete the TypeScript module

- **Description**: Rewrite skip predicate, monotonic arithmetic, in-place config edit, refusal classification and git/gh sequence in bash; ship in both knowledge corpora next to `coverage-gate.sh`; pair's CI sources the shipped asset; smoke-suite verified.
- **Pros**: Adopter needs only the installed KB — no Node, npm or network. Same family and verification story as sibling assets (2026-08-13); "the same shape pair runs" becomes literal.
- **Cons**: A **rewrite of a credential-handling, force-pushing write path** three weeks after landing, replacing ~85 white-box assertions with smoke coverage (several properties are not expressible without a stub-`gh`, env-dumping harness larger than the port). Contradicts the ADL governing this module (gate logic in a tested module). **Buys no portability**: the ratchet reads `GITHUB_EVENT_NAME`/`GITHUB_REF_NAME` and opens the PR with `gh`, so bash is exactly as GitHub-specific as TypeScript.

### Option 2: Ship the module as a self-contained Node asset in the KB (`assets/coverage-ratchet.mjs`)

- **Description**: Plain JavaScript with JSDoc types, run with `node .pair/knowledge/assets/coverage-ratchet.mjs`; unit tests import the asset from a package test.
- **Pros**: One file, installed with the KB, run identically by pair and adopters; unit suite survives.
- **Cons**: Leaves `tsc` and ESLint reach (KB corpora are documentation trees), so a 1,000-line credential-path program ships with **no type checking and no lint**; puts an executable Node program in a tree whose tooling (link checks, mirror guards, corpus scanners) treats every file as prose-or-shell.

### Option 3: Declare an extension point and let the adopter supply the implementation

- **Description**: `/pair-capability-setup-gates` asks the nested question and emits a step invoking a project-declared command (`PAIR_RATCHET_CMD`), documenting the contract pair's own step satisfies.
- **Pros**: Trivial to ship; no new distribution surface.
- **Cons**: Fails the story's acceptance: the step would not be "the same shape pair runs"; an enabled flag gives a *loud* no-op instead of a silent one.

### Option 4: Expose the existing module through the published CLI (chosen)

- **Description**: Implementation stays one unit-tested TypeScript module, moved to `apps/pair-cli/src/commands/coverage-ratchet/ratchet.ts`, behind a new `pair coverage-ratchet` command (metadata + parser + thin handler). `/pair-capability-setup-gates` emits a step invoking it with pinned `npx --yes @foomakers/pair-cli@<version>`; pair's CI invokes the same command from the dist built earlier in the job.
- **Pros**: No logic rewritten, no assertion lost; drift is structurally impossible (one implementation). The CLI is pair's **existing** adopter distribution channel; generated adopter-facing shell already shells out to it with a pinned `npx` (`scaffold-kb`'s `release.sh`, `PAIR_CLI` override). Argument validation gains a real parser: malformed invocation exits non-zero (the hand-rolled argv loop was untested).
- **Cons**: Widens the published CLI with a command humans rarely type (CI machinery); adopter path depends on Node + npm in their pipeline (a dependency shell assets lack); the module crosses a package boundary (KB-tools package to CLI app).

## Decision

**Option 4 — expose, do not port.**

1. **Porting buys language, not portability.** "Any stack, no runtime dependency" (why `coverage-gate.sh` is shell) is unavailable: the ratchet is bound to `gh` and GitHub's event/ref environment by its decided design (2026-07-30). A bash ratchet is equally GitHub-specific; the return would be the interpreter.
2. **The verification is the asset.** The governing ADL puts logic in a tested module because the safety properties are silent when broken. Trading ~85 executed assertions on a credential and force-push path for prose-and-smoke is a *regression in safety*. 2026-08-13 is not a counter-precedent: it moved shell that was ALREADY shell into an executable (gained execution); here the move would lose it.
3. **One implementation without either compromise.** A published command is a thin entrypoint over the module (the shape the gate-tooling ADL prescribes); pair's own step runs the same command, dogfooding the adopter's path.

**Ships / does not ship:**

- The KB gains **no** `coverage-ratchet.sh`. The guideline states what the generated step invokes and which parts of the mechanism are GitHub-Actions-specific, without implying portability.
- The generated step **pins the CLI version** (`npx --yes @foomakers/pair-cli@<version>`), as the generated release script does: pipelines generated today and in six months behave identically; unpinned `@latest` never enters adopter CI.
- Default stays `disabled` everywhere. This makes enabling the flag *work*; it turns it on for nobody.

## Consequences

### Benefits

- `Coverage baseline commit-back: enabled` now does what the KB says, for an adopter, via a command also runnable by hand to see the plan (`--dry-run`).
- One implementation, two thin invocations (pair's dist, adopter's `npx`); nothing to drift.
- Every property #372's review established is still asserted; wiring gained coverage: the parser is unit-tested, and the smoke scenario exercises the **adopter's** command, including `--help` discoverability that makes the silent no-op impossible to reintroduce unnoticed.
- Argument errors are loud (non-zero); every refused write stays a warning and exit 0, preserving independence of gate verdict and persistence (#372/AC6), now a two-sided exit contract in the CLI spec.

### Trade-offs and Limitations

- **The adopter's pipeline needs Node and npm** (GitHub-hosted runners have both; self-hosted or non-Node runners need them provisioned); stated in the guideline.
- **The published CLI carries a CI-only command**, documented as such; `pair --help` gains a line most humans never use.
- **Package boundary moved**: the ratchet leaves `@pair/knowledge-hub`'s tools (KB-corpus toolbox, not shipped as code) for the published app — ADR-014's forcing function, "a concrete workspace-dependency consumer": it is now a shipped capability, not repo tooling.
- **If a non-GitHub host ever needs the ratchet**, the substitution point is the pull-request call inside the module, not an env-var contract. Not done here.
- A user-facing command on a published package carries a changeset (ADL 2026-08-20); release stays the maintainer's call.

## Adoption Impact

- [way-of-working.md](../way-of-working.md): the `Coverage baseline commit-back` sub-flag's bullet gains the invocation an adopter's step uses (the shipped `coverage-ratchet` command) instead of implying pair's internal script. The framework default (`disabled`) and pair's own state (`disabled`) are unchanged.
- [tech/coverage-baseline.md](../coverage-baseline.md): the opt-in ratchet note gains the command name, so the file that documents the baseline says how a raise is proposed.
- [tier-aware-pipeline.md](../../../knowledge/guidelines/infrastructure/cicd-strategy/tier-aware-pipeline.md) (+ dataset twin): the pair-internal caveat is **removed** (it describes a limitation this decision ends), the commit-back gains **its own `push`-triggered workflow section** — deliberately NOT a step in the `pull_request`-triggered gate, where it could never write — and the Actions-specific parts are named.
- [coverage-config-example.md](../../../knowledge/assets/coverage-config-example.md) (+ dataset twin): same caveat removal, plus the adopter's credential scope stated as theirs to provision.
- [setup-gates](../../../../.claude/skills/pair-capability-setup-gates/SKILL.md) (+ dataset twin): asks the nested question only when the parent guardrail is enabled, records the flag, and emits the **separate push-triggered workflow** — never a step of the pull-request gate, where it could not write — only when it is on.
- No context-map change: this is a packaging/distribution decision inside `Integration & Process Standardization`, already the bounded context of both the gate tooling and the CLI's KB-lifecycle commands.
