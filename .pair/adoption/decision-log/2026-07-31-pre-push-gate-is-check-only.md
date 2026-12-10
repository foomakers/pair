# Decision: The pre-push quality gate checks formatting; it never applies it

## Date

2026-07-31

## Status

Active

## Category

Convention Adoption

## Context

The husky **pre-push** hook runs the repo-root `quality-gate` script, which included `turbo prettier:fix mdlint:fix` plus `markdownlint-fix.sh '*.md'` — repo-wide formatters in **write** mode.

The decisive problem is not noise, it is uselessness: **at pre-push the commits already exist**. A write-mode formatter rewrites the *working tree* and cannot touch what is being pushed, so its output goes nowhere unless the author notices and amends. Repo-wide, it also rewrites files the author never touched.

Observed three times in two days on the same two `pair-cli` version-check test files, each time because the hook reformatted files the author never touched: PR #388 was pushed with `--no-verify`; the files were swept into PR #411 by a `git add -A` and reverted; they were excluded by hand from PR #408. Once bypassing is routine the hook asserts nothing at all.

Generated artifacts are a second failure mode: in write mode, generated trees (`.source/`, `playwright-report/`, `test-results/`) were silently rewritten on every push. In **check** mode the same trees would **block** every push — a generated file must be able to do neither, so "gitignored ⇒ never formatted/checked" becomes a correctness requirement rather than a nicety.

## Decision

**Formatters run in check mode inside the gate; formatting is applied deliberately, by the developer, as a commit.**

- `pnpm format:check` is what the gate runs. It is the only formatting step reachable from `quality-gate`. It **aggregates** rather than short-circuits (`pnpm prettier:check; _p=$?; pnpm mdlint:check; _m=$?; exit $((_p > 1 || _m > 1 ? 2 : (_p || _m)))`): with `&&`, a prettier violation hid every markdownlint violation, so a contributor with both kinds of drift paid two push cycles. One run now names everything to fix. The aggregation preserves the DISTINCTION between a violation and a broken tool: either checker exiting above 1 (a wrapper that died — e.g. an unresolved `@pair/prettier-config` after a partial install) surfaces as exit **2**, not as the 1 that means "run `pnpm format`". Collapsing both to 1 would send a contributor to the fix command for a failure the fix command cannot touch.
- `pnpm format` (= `pnpm prettier:fix && pnpm mdlint:fix`) is the write-mode command a developer runs when the check fails. Both compose the existing root scripts rather than re-typing their bodies, so check and fix cover the same file set by construction (including root-level `*.md`, which only the root `mdlint:*` scripts reach — `turbo` runs tasks in workspace members only).
- The gate is guarded against regression by `pnpm gate:composition` → `packages/dev-tools/src/quality-gates/pre-push-gate-composition.ts`, which reads the real root `package.json`, **expands runner references transitively** (`pnpm x`, `pnpm run x`, flagged forms like `pnpm -s x`, and the `npm run` / `yarn` spellings — a single token between the runner and the script name would otherwise defeat the expansion), and fails if any write-mode formatter is reachable from `quality-gate`. The offender list is **symmetric across the tools** — turbo task, `bin` alias / `.sh` entrypoint, and the raw CLI with its write flag (`prettier --write`, `markdownlint --fix`, `eslint --fix`) — since a list covering one tool's shell form and not the other's leaves an equally plausible regression shape open. The **intended** invariant is "no step reachable from the gate writes files", not merely "no write-mode *formatter*", and the offender list is widened to match it beyond the formatters: eslint's autofix (`lint:fix` → `eslint . --fix`), plus the two root scripts this repo already defines whose job IS to write — `sync-version` (→ `sync-version-in-docs.ts`, `writeFileSync` across every `.md`/`.mdx` it walks; its `--check` dry-run is spared, bounded to the same command segment) and `test:perf` (→ `benchmark-update-link.ts`, a scratch KB tree plus `reports/performance/benchmark-report.json`, no dry-run, banned outright). It also fails if the gate stops *running* the guard (a mention such as `echo gate:composition` does not count), or if the remedy it advertises (`pnpm format`) ceases to exist.

  **What is actually enforced is that explicit list, not the invariant in general.** A newly added, differently named writer — or one reached through a package script, whose body the guard never reads — passes green and is caught by review, not here. The list is deliberately explicit rather than a `/:fix/`-style pattern: a guard that fires on strings it has no opinion about gets disabled. So "add the write script to `WRITE_MODE_FORMATTERS`" is part of adding a write script to this repo.
- Both formatter wrappers (`tools/prettier-config/bin/*`, `tools/markdownlint-config/bin/*`) additionally honour the repo's own `.gitignore` files (repo root + the package being checked), so gitignored/generated output is never formatted and never blocks a push — without enumerating generated directories reactively. The ignore assembly lives in ONE sourced helper per tool (`bin/_ignore-args.sh`, `bin/_ignore-file.sh`), because check and fix seeing the same file set is an invariant and duplication is how it drifts (`dup:check` scans TypeScript only, so shell drift is invisible to it).
- The two tools resolve those patterns against different bases, so the root `.gitignore` is **re-anchored to the cwd for markdownlint** (`bin/_reanchor-gitignore.awk`): prettier resolves each ignore file's patterns against that file's directory — git semantics — while markdownlint-cli resolves them against the cwd, which would make a path-anchored entry (`apps/website/gen/`) match nothing from inside that package and block every push from it.

## Alternatives Considered

- **lint-staged / pre-commit auto-fix** (the alternative the story offered): a pre-*commit* hook formatting only staged files *would* be correct in principle — the fix lands in the commit being created. Rejected for now: it adds a dependency and a second hook, moves the failure earlier into every commit (this repo commits per task, often mid-work), and cannot cover the "already committed, about to push" case the gate exists for. Check mode at pre-push achieves the goal (no unrelated rewrite, violations still fail before push) with no new tooling. Revisitable as its own story if manual `pnpm format` proves annoying in practice.
- **Keep write mode, restrict it to changed files**: rejected. Still cannot fix the commits being pushed, and computing "changed files" at pre-push means the diff against the upstream ref — logic the hook does not have and that varies by push shape.
- **Drop the formatters from the gate entirely**: rejected. That silently removes the assurance; a formatting violation in a changed file would reach CI (where no `format:check` job exists) unnoticed.
- **Enumerate generated directories in the shared ignore files**: rejected as the primary mechanism. It is reactive — each new generated tree blocks a push until someone adds a line — and it was already the cause of two blocked pushes here. Delegating to `.gitignore` makes the rule declarative.
- **A comment/doc line saying "don't put `:fix` in the gate"**: rejected as the only safeguard. The regression is one word and its symptom (a diff full of unrelated files) reads as author error, not tooling behaviour; the executable guard is what makes it non-silent.

## Resolved Decision (2026-08-05) — neither A nor B; a dedicated command instead

Closed 2026-09-01 by story #419.

The mirror remedy was naming the wrong command. `PRE_PUSH_REMEDY`, `DEVELOPMENT.md` and its docs-site twin said `pair update`, which resolves and installs the **published** KB; a mirror divergence needs regeneration **from the local dataset**. A contributor faced with that command reasonably chose to hand-port the mirror (three of seven incidents).

- **Declined A — the gate applies the fix, then still fails** (`pnpm format || true` before `format:check`): a hook writing files the contributor never staged is the symptom this ADL removed, and at pre-push the fix cannot reach the commits being pushed.
- **Declined B — `pnpm format` also runs `pair update`**: `pair update` is an install command; folding it in would let every formatting run change the knowledge base and make `format` write outside format scope.

Decided, three parts:

1. **A dedicated command** regenerating the mirrors from the local dataset only, deterministic and idempotent, no version resolution: root script `pnpm mirrors:regenerate` (`scripts/regenerate-mirrors.sh`, wrapping `pair update --source <local dataset> --offline`, no check mode).
2. **The gate names that command** in its remedy, in all three places, replacing `pair update`: `PRE_PUSH_REMEDY`, `DEVELOPMENT.md`, its docs-site twin (and both mirror guards' failure messages).
3. **`/pair-capability-publish-pr` runs it** in Phase 1, before its gate, committing the output separately when it drifted (see [2026-09-01-publish-pr-realigns-mirrors-before-the-gate.md](./2026-09-01-publish-pr-realigns-mirrors-before-the-gate.md)).

`pnpm format` stays formatting and the gate stays check-only.

## Consequences

- `pnpm quality-gate` no longer modifies the working tree. A formatting violation in a changed file still fails the push, with `pnpm format` named in the failure message.
- Contributors must run `pnpm format` themselves after a `format:check` failure; documented in [DEVELOPMENT.md](../../../DEVELOPMENT.md) (Quality Gates + Root-Level Commands) **and in the published copy** `apps/website/content/docs/contributing/development-setup.mdx`. The two copies are hand-kept (`docs:staleness` checks skill/CLI counts and dead `/docs` links only; `format:check` does not read `apps/website/content` prose), so any change to the gate's composition touches both. The load-bearing paragraph (gate list + "never formats" + two-step remedy) is kept **byte-identical between the two files except for the ADL link form** (relative path vs GitHub blob URL), so a `diff` of the two paragraphs is a one-line diff when in sync. The claim is scoped to that paragraph: the surrounding root-command blocks legitimately differ, and demanding byte-equality there would teach readers to ignore the signal.
- The hop count from `packages/dev-tools/src/quality-gates/` to the repo root lives in one module (`repo-root.ts`), imported by all four gate tools in that folder — it had drifted into four copies of the same `resolve(__dirname, '..', '..', '..', '..')`, which is the duplication ADR-014 records as already broken once by a folder move.
- The guard (`gate:composition`) runs inside the gate, and its unit test asserts the real root `package.json` — so removing the guard from the gate fails the test suite that the gate itself runs.
- The new gate tool follows the ADR-014 shape shared by its siblings in `packages/dev-tools/src/quality-gates/`: an importable, unit-tested module plus `main()` behind a `require.main === module` guard (no separate `-cli.ts`).
- The wrappers' ignore delegation — which the guard cannot see, since it inspects `package.json` scripts only — is covered by the `format-ignore-delegation.sh` smoke test (both tools, check and fix, inside a throwaway git repo with its own prettier config so discovery cannot escape the fixture), per the gate-tooling ADL (2026-07-13): script/CLI surfaces are verified by smoke test, not by unit test. The check-mode half asserts **exit status** (1 = violations, anything else = broken wrapper) and the absence of tool-error output, because both tools name the offending path inside their own error text. The re-anchoring awk is covered table-driven in the same scenario (one fixture `.gitignore`, three cwd positions), since its branches fail as a silent OVER-ignore.
- `turbo.json` declares the ignore sources as `globalDependencies` (root `.gitignore`, the shared ignore files, both `bin/` dirs). The formatter tasks are cacheable, so without it an edit to `.gitignore` touches no package file and turbo replays a pre-change result — a stale PASS, or a stale FAIL a developer cannot clear.
- Enforcement point is the local hook only. CI runs `lint` and coverage but no `format:check`, and `--no-verify` still skips the hook — deliberately unchanged here (CI workflow changes are out of scope for #394). Tracked as story **#413**.
- `format:check` covers workspace packages plus root-level `*.md` only: `.pair/**`, `scripts/**` and root-level JSON are checked in neither mode (pre-existing, unchanged here). Tracked as story **#414**.
- **The remedy is two-step for one file set, because format scope and mirror scope disagree.** `packages/knowledge-hub/dataset/.skills/<cat>/<name>/SKILL.md` IS in format scope (workspace package); its generated twin `.claude/skills/pair-<prefixed>/SKILL.md` is NOT (`.claude/` is not a workspace member — `pnpm-workspace.yaml` lists `apps/*`, `packages/*`, `tools/*`, and the root `mdlint:check` extra step globs a non-recursive `'*.md'`). `packages/knowledge-hub/src/tools/skill-md-mirror.ts` asserts the two are byte-equal by regenerating the `.claude` copy through the real `pair update` transform. So a format-only edit to the dataset copy turns a green `format:check` into a red `skills:conformance` **later in the same gate**. The two-step remedy — re-sync the mirrors with `pnpm mirrors:regenerate` in the same commit — is stated in `DEVELOPMENT.md`, the `development-setup.mdx` twin, and `PRE_PUSH_REMEDY` (unit-tested). The **structural** fix is bringing both copies into one format scope — noted on story **#414**, whose body lists `.claude/**/*.json` but neither `.claude/skills/**/*.md` nor this mirror-guard coupling.
- Framework-scope guidance (`.pair/knowledge/.../quality-gates.md`) showed `prettier:fix` as the example gate command; corrected to `format:check` with the reason in the cell (closes the framework half of #415). The bootstrap dataset template `dataset/.pair/adoption/tech/way-of-working.md` was corrected too (gate line + Custom Gate Registry row, promoted to `Required: Yes`, since a check that neither fixes nor blocks is weaker than the auto-fixer it replaced), so a newly bootstrapped project does not inherit the anti-pattern. Promoting this project decision to framework guidance is a separate, framework-audience decision; tracked as story **#415**.

## Adoption Impact

- [way-of-working.md](../tech/way-of-working.md): Quality Gates section — the gate contents bullet names `format:check` + `gate:composition`, plus a short "formatters never run in write mode" bullet pointing to this ADL; the Custom Gate Registry row for gate 1 describes it as "formatting check (never fix)".
- [tech-stack.md](../tech/tech-stack.md): the markdownlint entry notes the gate reaches `mdlint:check` only, `mdlint:fix` being reachable through `pnpm format`.
- **This ADL** has no knowledge-base/dataset mirror: sibling ADLs in `adoption/decision-log/` are adoption-only records (see [2026-07-13-gate-tooling-code-in-tested-modules.md](./2026-07-13-gate-tooling-code-in-tested-modules.md)), and the decision is project-level.
