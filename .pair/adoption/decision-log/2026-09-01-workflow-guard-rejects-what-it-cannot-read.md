# Decision: the format-workflow guard PARSES `format.yml` with `yaml@2.8.2`, and every rule is an allow-list over the parsed document

## Date

2026-09-01 (amended 2026-09-03)

## Status

Active (amended 2026-09-03 — parse with yaml@2.8.2 instead of rejecting unreadable spellings)

## Category

Convention Adoption

## Context

`packages/dev-tools/src/quality-gates/format-workflow-composition.ts` asserts the shape of
`.github/workflows/format.yml`. It used a hand-rolled line reader (`blockUnder`, `listValueOf`,
`scalarAt`, `keysAt`, `stepsOf`, `withoutBlockScalars`) understanding a subset of YAML that moved
every time a reviewer measured it, in **both** directions (nine measured instances, PR #477
rounds 5-14):

- **Fails OPEN** on valid spellings GitHub honours: flow mappings
  (`pull_request: { branches: [release] }`, `push: { branches: [release] }`, `paths-ignore` in
  flow form), anchors/aliases, and flow/JSON-spelled steps (`- { run: npx prettier --write . }`,
  `- { uses: creyD/prettier_action@v4 }`), invisible to the write-mode scan: `ok=true` while the
  check never runs or the checkout is rewritten (AC6, AC7).
- **Fails CLOSED** on correct workflows: indentless block sequences (`branches:\n- main`),
  quoted `run: "pnpm format:check"`, CRLF, workflow-level `permissions:` inherited by the job,
  and `isSetupCommand` not unquoting (`run: "pnpm install"`).

Patching one line at a time never finishes: the guard re-implements a YAML reader. ADL
[2026-07-29](./2026-07-29-yaml-parser-for-generated-yaml-tests.md) already adopted `yaml@2.8.2`
and rejected hand-rolled YAML checkers ("a parser written to the same (mis)understanding as the
generator validates nothing"); read for a guard, a reader written to the rule set's
understanding asserts only what its author imagined.

## Decision

**The guard PARSES `.github/workflows/format.yml` with `yaml@2.8.2`, and expresses every rule as an
allow-list over the parsed document. The hand-rolled line reader is retired.** Landed in PR #477:

- **One parse, at the top.** A parse error is itself a reported problem, so an unparseable file
  is red (fail-closed, enforced by the parser).
- **Every rule reads nodes, not lines.** `blockUnder`, `listValueOf`, `scalarAt`, `keysAt`,
  `stepsOf`, `withoutBlockScalars`, `isIndentlessItem`, `blockItems` and callers are deleted.
- **The four spelling-rejection rule families go with the reader** — `flowStyleProblems`,
  `relocationProblems`, `aliasProblems`, `eventListProblem`. Flow mappings, JSON-spelled steps,
  indentless sequences, anchors and aliases are resolved by the parser and subject to every
  semantic rule.
- **Every SEMANTIC rule survives over the parsed document, and stays an ALLOW-LIST.** Trigger set
  and filters (`paths`/`paths-ignore` banned, base branch, `types`, `branches-ignore`, tags-only
  `push`, `pull_request_target`); `concurrency.group` keyed on the ref and `cancel-in-progress`
  scoped to `pull_request`; `permissions` at both levels with no write scope; job identity — the
  host job, its display name, no `strategy:`, no `needs:`, no `if:`, no `defaults:`; the step
  allow-lists — `uses:`, the checkout's `with:` inputs, the checking-command EQUALITY on
  `pnpm format:check`, the remedy's scope-and-`decides()` contract, and `SETUP_COMMAND_LINES`; and
  the write-mode formatter/auto-commit ban. None relaxed: an equality stays an equality, on the
  resolved value. `if:`, `uses:`, `with:`, the checking command and the setup commands are narrow
  canonical spellings; everything else is a deliberate edit to the guard. The parser changes what
  "a spelling the guard can follow" means; it does not license a deny-list.
- **`run:` bodies stay shell, not YAML.** The parser hands each `run:` scalar over as a string and
  consumers of `extractRunBlocks` scan it as shell (`#` comments still stripped quote-aware, the
  SHELL's rule).
- **Merge keys stay rejected.** `yaml@2.8.2` leaves `<<` unmerged and GitHub **refuses to run
  the file** (probe run
  [33724280781](https://github.com/foomakers/pair/actions/runs/33724280781) on PR #477:
  `jobs:` using `<<: *base`, zero jobs, "invalid workflow file"), so the job/workflow key
  allow-list rejects `<<`, with the producer's verdict behind it. Same probe series: flow trigger
  mapping, anchors, an alias deciding a trigger, a JSON step and job-level `env:` reaching a step
  all RAN; an unknown top-level key was rejected. The allow-lists agree with the producer on
  every row.
- **`runs-on` must be exactly one label** (round 17). An allow-list over ELEMENTS is not an
  allow-list over the VALUE: GitHub **ANDs** a list's labels and no hosted image carries two
  image labels, so `[ubuntu-latest, ubuntu-22.04]` names NO machine (probe run
  [33782665948](https://github.com/foomakers/pair/actions/runs/33782665948): `d8-two-ubuntu` and
  `d8-three-ubuntu` stayed `queued`; `[ubuntu-latest]` and `[ubuntu-latest, ubuntu-latest]`
  completed, GitHub dedupes). Deliberately narrower than the producer on one row: the
  duplicate-label spelling runs on GitHub and is rejected here, a false RED naming the one-label
  spelling, never a false green; dedupe-before-counting buys a spelling nobody writes at the cost
  of a second acceptance path.
- **Workflow keys, every JOB's keys, and the remedy's shell are allow-lists too.** (a) A job-level
  `env:` reaches the checking step whatever the step allow-list says: `NODE_OPTIONS=--require=<one-line shim>`
  makes the pinned prettier 3.6.2 print the offending filename and exit **0**, so `format`
  reports SUCCESS on unformatted code (the `with: ref: main` loss class as a job key).
  `container:`/`services:` are the `uses:` third-party-code argument one level up. (b) The
  remedy's shell, the last deny-list: `npx dprint fmt` and `git commit -am style && git push`
  beside the required message were green. It is now quoted `echo`/`printf` only.
- **The test suite migrates with the module, not rewritten.** A RED mutation stays RED with the
  same cause. Cases asserting REJECTION of a legal spelling INVERT (flow trigger mapping, JSON
  step, anchored `cancel-in-progress`, aliased `branches:`, CRLF, quoted `run:` go GREEN) with the
  semantic rule still enforced on the resolved value (`pull_request: { branches: [release] }`
  stays RED for being off the base branch, not for being flow).

**Binding, not re-derivable as "defer".** The superseded decision's flip trigger ("anything that
still fails OPEN, or the first rule needing real structure (nested `with:`, matrix jobs)")
FIRED at round 12; the maintainer decided at the merge gate on **2026-09-02 and again on
2026-09-03** to take the migration in this PR.

## Alternatives Considered

- **Keep the hand-rolled reader under "reject what you cannot read"** (the superseded
  2026-09-01 decision): rejected 2026-09-03. It closed the fail-open class at the cost of five
  fail-closed findings (rounds 12-14) and a reader extended per new spelling.
- **Defer the migration to a follow-up card**: rejected. Per ADL
  [2026-08-12](./2026-08-12-implementation-never-files-a-card-it-extends-the-story.md),
  implementation extends the story; deferring ships the guard on the reader whose
  incompleteness is why the rules exist, with the trigger already fired.
- **Teach `blockUnder` to parse flow mappings**: rejected — a second reader to keep in step;
  the next unknown spelling fails open again (the "hand-rolled checker" ADL 2026-07-29 rejected).
- **Parse block style only and pattern-match the flow spelling into existing rules** (e.g. drop
  the `^\s*` anchor of the `paths`/`paths-ignore` regex): rejected — fixes the one key a reviewer
  named, leaving `branches`, `types` and future trigger keys reading as "no filter".
- **A different parser (`js-yaml`, a GitHub-Actions-specific schema validator)**: rejected —
  `yaml@2.8.2` is already adopted (ADL 2026-07-29) and a catalog entry; a schema validator
  asserts a valid workflow, nothing about this guard's properties.

## Consequences

- **Tech-stack impact: `yaml` gains a second consumer.** `@pair/dev-tools` declares
  `"yaml": "catalog:"` (the catalog pins `yaml: 2.8.2` in `pnpm-workspace.yaml` for
  `apps/pair-cli`): no new package resolved. Dev-only: `@pair/dev-tools` is `private: true` and
  the module runs under `ts-node` from `format-workflow:check` and `pnpm test`. This widens
  ADL 2026-07-29's rule to its mirror image: **consumed YAML is asserted by parsing too**.
- **The module is expected to shrink** (1984 lines at `37cf84b4`). An expectation, not an
  acceptance criterion: every semantic rule keeps its mutation test and every RED mutation stays RED.
- **A correct workflow stops being red for its spelling.** Flow style, anchors, indentless
  sequences, CRLF and quoted scalars are the contributor's choice again; the workflow header
  comment and module header no longer advertise a block-style requirement.
- **What closes is "spelling X is invisible / false-fails". What remains is a MISSING RULE**
  (rounds 7-9: tags-only `push` fires for tag refs only, `concurrency.group` keyed on the ref,
  the check context is the job's DISPLAY name so `name:` and a matrix rename it; round 12's rule
  gaps; round 13's `SETUP_COMMAND_LINES`, the last deny-list, replaced by a toolchain
  allow-list), which no parser prevents, hence the allow-list discipline.
- **The migration's risk is carried by the test suite**: 321 tests before; 362 after, every RED
  mutation still RED with the same cause.
- With the two relocation surfaces above, the module header's claim that every surface is an
  allow-list is true.

## Adoption Impact

- `.pair/adoption/tech/way-of-working.md` — the `format` required-check bullet no longer lists
  "the block-style requirement"; it names the key allow-lists, and the ADL reference states the
  guard parses and an unparseable file is itself a problem.
- `.pair/adoption/tech/tech-stack.md` — the `yaml v2.8.2` entry covers YAML this repo generates
  OR consumes and names both declaring packages (`packages/dev-tools/package.json` declares
  `"yaml": "catalog:"`).
- ADL [2026-07-29](./2026-07-29-yaml-parser-for-generated-yaml-tests.md) is **extended, not
  superseded** — same parser, same argument, second consumer.
- `.pair/llms.txt` — regenerated with the production generator (the title changed).
