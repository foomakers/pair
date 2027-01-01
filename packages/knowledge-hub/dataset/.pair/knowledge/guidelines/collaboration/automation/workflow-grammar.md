# Workflow grammar — version 1

A **workflow** is a YAML file of typed steps. `pair-cli run <workflow> --card <id>` runs its steps on one card. By default each step waits for the previous one. Explicit `needs` dependencies let independent review and approval steps without gates overlap. The file is the process: what runs, in which order, with which skill and options.

The step kinds are in [workflow-kinds.md](workflow-kinds.md). For a shipped example, see [workflow-quick.md](workflow-quick.md).

## Authoring and recovery

Use `/pair-capability-workflow` `create` to propose a new definition or changes to an existing one, `configure` for execution settings and mapping, and `explain` to inspect a definition. `edit` is not a documented mode. The skill validates in isolated staging and uses its `expand` command for includes; validation and expansion, not a visual reading of YAML, determine the resolved result. It reports errors and warnings, shows diffs for replacements and mapping changes, and requires explicit approval before writing validated files. Shipped files are replaced by project overrides, never edited.

For a routing simulation, `assess.tier` declares `risk:green` and `risk:red`: green selects fast, red selects standard, and a missing value remains unknown under `not`. A conditional include is evaluated once for its group. `classify-risk` takes `initial` or `reassess` via `with`, not configuration. If an edit references an undeclared output such as `assess.missing`, validate the staged proposal, inspect the diagnostic, correct the reference and revalidate. Keep the original unchanged until the corrected diff is approved. Mock-output dry runs preview routing without launching steps.

## Where a workflow lives

`pair-cli run <workflow>` takes the argument as:

1. a path, when that file exists;
2. else `.pair/adoption/tech/workflows/<name>.yaml` of the project;
3. else the knowledge-base default of that name. Quick falls back to its [portable definition](workflow-examples/quick.yaml) when the project has no adopted copy.

`--dry-run` prints the file it resolved. Add `--mock-outputs <file.json>` to simulate routing with a JSON map of step IDs to outputs (loop outputs are arrays, one per round). The preview reports run, skipped and unknown steps without launching them. Missing values remain unknown under negation; mock outputs must match the step output schema.

## Customize a workflow

No extra syntax: a project adapts a shipped workflow with the three files it already has.

| Change | How |
| ------ | --- |
| Override | Put `.pair/adoption/tech/workflows/<name>.yaml` with the shipped name. It replaces the knowledge-base default; `pair-cli run <name> --dry-run` names the file used. |
| Extend | Write a workflow with a step that includes the shipped one (`uses: <name>`) and add steps before or after it. |
| Remove | Copy the shipped workflow under its name and delete the step. |

An overriding or extending file is validated like any workflow.

## Share review providers across workflows

Set `with.provider` on a review step to select a version 1 map by name.
The shipped workflows `review-with-providers` and `review-and-gate-with-providers`
both select `team-review`. The second also runs the PR gates after review.

```yaml
steps:
  review:
    kind: review
    with: { provider: team-review }
```

Pair looks up `.pair/adoption/tech/capability-providers/<name>.yaml` in the project
first and uses the shipped map of that name when the project file is absent.
To change the coupling assessor in both examples, add this file as
`.pair/adoption/tech/capability-providers/team-review.yaml` and set the coupling
entry point to the installed skill or adapter that implements that slot.

```yaml
version: 1
bindings:
  review.assess-cost: { entryPoint: pair-capability-assess-cost }
  review.assess-coupling: { entryPoint: pair-capability-assess-coupling }
```

For each slot, an explicit invocation override wins, followed by an explicit
entry in the selected map, the project's per-slot adoption in
`.pair/adoption/tech/capability-bindings.json`, and the shipped `default` map.
A partial map supplies only its listed entries. An omitted slot uses project
per-slot adoption when set and otherwise inherits from the shipped `default`
map, even when a shipped map has the same name as the project map.
Leaving `with.provider` unset keeps the existing review resolution.

Run `pair-cli run review-with-providers --card <id> --dry-run` to see the selected map,
its file, and each slot's installed entry point and winning source.
Pair stops before launch on an invalid selection. For a missing map, add the
named file or select an existing map. Correct invalid YAML, duplicate entries,
or unknown slots in the selected file. For an unavailable or incompatible
binding, install or enable a compatible provider or correct its entry point.
Preview again after editing. Review continues to enforce each slot's contract
and its mandatory quality gates.

### Configure versioned prompt mappings

A binding can declare `requestPrompt` and `resultPrompt` independently. Each
reference is a relative Markdown path beneath the selected map's directory.
Only the winning map entry supplies prompts. Preflight checks that each file
is readable, nonempty UTF-8 Markdown and stays inside the map directory
after symlinks resolve. It pins the text and SHA-256 revision before launch. An
omitted stage leaves that boundary in the provider's native shape, which
preflight checks against the slot contract.

A `resultPrompt` on `review.assess-coupling` must return one finding per line
in the form below. Review rejects any other line, and any finding whose
integration cannot be verified against the pinned diff and endpoint source.
At least one endpoint must have changed. With only a `requestPrompt`, review
preserves the exact native Markdown, including continuation lines, and
independently verifies each finding against the same integration and
changed-endpoint requirements. An unverifiable finding stops the handoff.

```text
- **<critical|significant|tolerable>** `<path>` ↔ `<path>` · strength <intrusive|functional|model|contract> · distance <low|moderate|high> · volatility <low|medium|high>[ (estimated)] — <reason>
```

The [mapped coupling example](../../../../adoption/tech/capability-providers/mapped-coupling.yaml)
selects `fixture-review-coupling` and uses these declarations.

```yaml
version: 1
bindings:
  review.assess-coupling:
    entryPoint: fixture-review-coupling
    requestPrompt: coupling/request-v1.md
    resultPrompt: coupling/result-v1.md
```

Use `with: { provider: mapped-coupling }` on a review step. Enable an installed
specialist with that identity and native ports `change` and `report`, or
set the binding identity to your enabled specialist and adapt the prompts to
its declared ports. The request prompt selects the reviewed diff for `change`.
The result prompt translates the specialist's `report` into the coupling verdict
and findings. Architecture (Coupling) records the slot version, selected map
and source, installed identity, and SHA-256 revision of each prompt used.

Reuse assessment evidence only for the same installed identity, reviewed head
and prompt revisions. Use the shipped `team-review` map or the shipped default for the direct built-in
control on the same diff. Review still applies its own gate and approval rules.

## Project kinds

A project declares an agent kind as `.pair/adoption/tech/kinds/<name>.yaml` and cites it with `kind: <name>`. Only cited kinds are loaded; without a `kinds/` directory there are only the shipped kinds.

| Key | Required | Meaning |
| --- | -------- | ------- |
| `version` | yes | `1` |
| `name` | yes | The file name without `.yaml`. Not a shipped kind name, not `loop`. |
| `skill` | yes | The skill the step runs. |
| `inputs` | no | JSON Schema of what the step receives: launch arguments or outputs of earlier steps. |
| `outputs` | no | JSON Schema of the fields the step returns besides `status`, `summary`, `reason` and `handoff`. A missing or mistyped output is `failed`, reason `invalid-result`. |
| `description` | no | One line. |
| `with` | no | JSON Schema of the options under `with`. Without it the kind accepts none. |
| `escalations` | no | Text for `failed`, `blocked` and `needs-decision`, shown in the launch message. |

Schemas use the keywords of the package validator: `type`, `description`, `const`, `enum`, `anyOf`, `pattern`, `required`, `properties`, `additionalProperties`, `propertyNames`, `minProperties`, `minimum`, `maximum`, `items`. A project kind is an agent kind: no `host`, no code rule; use a `gate` step for a deterministic check. The validator refuses an unknown key, a `name` that differs from the file name, a missing `skill`, a keyword outside the subset and a reserved name, each with file, line, key and fix. A run freezes the cited kind files; a resume uses the frozen copies and warns when a file changed.

```yaml
# .pair/adoption/tech/kinds/security-scan.yaml
version: 1
name: security-scan
skill: security-scan
description: Scan the diff of a card.
inputs:
  required: [card]
  properties: { card: { type: string } }
outputs:
  required: [severity]
  properties: { severity: { enum: [low, high] } }
escalations:
  blocked: no scanner installed
```

```yaml
# .pair/adoption/tech/workflows/scan.yaml
version: 1
name: scan
steps:
  scan: { kind: security-scan }
  fix: { kind: generic, skill: security-fix, when: { output: scan.severity, is: [high] } }
```

## The file

```yaml
version: 1
name: quick
description: Implement a card and review the result.
steps:
  implement:
    kind: implement
  review:
    kind: review
```

| Key           | Required | Meaning                                                              |
| ------------- | -------- | -------------------------------------------------------------------- |
| `version`     | Yes      | The grammar version. Only `1` is known.                              |
| `name`        | Yes      | The workflow name. It equals the file name without its extension.    |
| `description` | No       | One line for people.                                                 |
| `aliases`     | No       | Names the steps cite, each with its default `engine`, `model`, `effort`; a configuration sets them (see [workflow-configuration.md](workflow-configuration.md)). |
| `steps`       | Yes      | A non-empty map of steps, by id. File order supplies the default dependencies.  |

### Step properties

| Key | Type and values | Default | Applies to | Example |
| --- | --- | --- | --- | --- |
| `kind` | Shipped kind, project kind or `loop`. | Exactly one of `kind` and `uses`. | The kind determines its inputs, `with` keys and result contract. | `kind: implement` |
| `skill` | The exact skill name used by the engine, optionally qualified by a plugin. | The kind's default. Required for a `generic` step without an include. | Agent steps. Host kinds execute directly. | `skill: pair-process-review` |
| `interactive` | Boolean. | The kind's default. Ordinary agent kinds default to `false`. | A skill step with `true` runs in the session conversation. The terminal parks and prints the session resume command. | `interactive: true` |
| `context` | `fresh`, `handoff` or `resume`. | `fresh` for review, `handoff` for other agent kinds. | Agent steps, including loop children. Structured inputs are always available. | `context: fresh` |
| `prompt` | Literal text, or `{text, at}` / `{file, at}` with exactly one of `text` and `file`. Up to 300 words. A literal equals `{text: <same>, at: after}`. | Absent. | Agent steps, including loop children. | `prompt: Check the release notes.` |
| `prompt.at` | `before`, `with` or `after`: where the prompt goes relative to the skill invocation. | `after`. | Object prompts. | `prompt: {file: prompts/review.md, at: before}` |
| `script` | A path, or `{file, args, timeout}` (seconds, default 600). | Absent. | `classify` steps: exactly one of `script`, `prompt` or `skill`, plus `outputs`. The host runs the script in the card worktree with JSON `{context, inputs}` on stdin; stdout is one JSON object of outputs, stderr goes to the step log, exit 0 is success. No agent runs. A nonzero exit, a timeout or output that does not match `outputs` is `failed` (`script-failed`, `timeout`, `invalid-result`) and follows `retries` and `escalate`. An agent retried after `invalid-result` receives the per-field detail, never its raw output. | `script: ./scripts/classify.sh` |
| `args` | Map of argument names to short plain-text values. | Absent. | Agent steps. | `args: { spec: docs/spec.md, mode: strict }` |
| `when` | A condition: `all` or `any` (non-empty lists), `not`, card filters (`has`, `lacks`, `status`, `assignee`; AND between keys), or an earlier `output` (`<step>.<field>[.<nested>]` or `status`) with one operator: `is` (value or list), `gt`, `gte`, `lt`, `lte` (numbers), `exists` (boolean). Nest to any depth. | Run unconditionally. | Executable steps other than a loop's `until` child. Only a true condition runs the step; false and unknown skip it. A missing output (producer skipped, optional field absent) is unknown; `not` of unknown stays unknown; `exists` is never unknown. Operators are checked against the output's declared type before launch. | `when: { output: implement.status, is: [failed] }` |
| `each` | `cards`. | Absent. | A top-level step after a step that returns `cards`; refused inside a `loop`. The host runs the step, or the included workflow, once per produced Draft story, each as its own run through the batch scheduler. Epics and non-Draft cards are `not-applicable`; no cards skips the step. | `each: cards` |
| `uses` | String naming an included workflow. | Absent. | An include call, written instead of `kind` and never with it: a step with both or neither is refused. The included steps replace the call in file order. A `when` on it is decided once for the whole group: only `true` runs it, false or unknown skips every included step, which then exposes no outputs and satisfies its dependents. `with` binds only params the included workflow declares. | `uses: shared` |
| `with` | Object of kind-specific options. | Empty object and kind defaults. | Executable steps. On an include, the bindings of the callee's `params`. | `with: { question: 'Merge this PR?' }` |
| `gates` | List of gate keys, `target:<name>` values or project-owned `command:<shell line>` entries. | Empty. | Post-success checks for executable steps. On `gate`, it supplies the gate's commands and takes precedence over `with.gates`. | `gates: [target:increment]` |
| `timeout-minutes` | Integer from 1 to 35791. | Run cap from `--iteration-timeout`, when set. | Agent processes launched by `pair-cli run`, including loop children. The step value overrides the run cap per attempt. | `timeout-minutes: 15` |
| `retries` | Nonnegative integer. | No retries and existing failure routing. | Agent processes launched by `pair-cli run`, including loop children. | `retries: 2` |
| `on-failed` | `stop` or `continue`. | `stop`. | Top-level executable steps. Shorthand for `escalate.failed`. Inside loops, use a child `escalate` rule. | `on-failed: continue` |
| `on-resume` | `{ reason, step }` with a non-empty reason and earlier top-level step ID. | Absent. | Top-level executable steps. A stopped failure with that reason refreshes the linked PR head and replays from `step` on resume. | `on-resume: { reason: head-changed, step: review }` |
| `needs` | List of earlier step IDs, unique. | Absent: the previous step in file order. `[]`: no dependency. | Top-level and included executable steps. A step is ready when every step it needs settles (`ok`, `skipped`, or `failed` with `on-failed: continue`). Steps that can run at once share the worktree only when both are read-only (`review`, `approval`). | `needs: [review-a, review-b]` |
| `alias` | String declared under `aliases`. | Step or run configuration. | Steps that launch an agent. The alias supplies engine, model and effort defaults. | `alias: build` |
| `state` | `Draft`, `Ready`, `In Progress`, `Review`, `Done` or `none`. | The kind's transition, when defined. | Executable steps. `none` disables the transition. `Ready` and `Done` take effect on success. | `state: none` |
| `until` | String naming a child step. | Required for a loop. | Loops. The child must run, and `ok` ends the loop. | `until: review` |
| `max` | Positive integer counting rounds started. | Required for a loop. | Loops. A run configuration may override the bound. | `max: 3` |
| `on-max` | `escalate` or `fail`. | Supply this or `escalate.exhausted`. | Loops. `escalate` parks. `fail` makes the run failed and cannot be combined with an explicit exhaustion rule. | `on-max: escalate` |
| `steps` | Non-empty ordered map of child IDs to steps. | Required for a loop. | Loops. Nesting another loop is invalid. | `steps: { review: { kind: review } }` |
| `escalate` | Map of status to `stop`, `continue` or `{ do, comment }`. | [Outcome defaults](#outcomes-and-escalation). | Executable steps handle their own outcomes. A loop accepts only `exhausted`. | `escalate: { failed: continue }` |

A step id starts with a lower-case letter and continues with lower-case letters, digits and hyphens: it names a directory of the run.

### Use an external skill

```yaml
steps:
  implement:
    kind: implement
    skill: vendor:implement-spec
    args: { spec: docs/spec.md, mode: strict }
```

Use the name the engine advertises, including a plugin prefix when present. Validation checks the effective skill on the step's engine before launch. An unavailable skill produces an error with its name and step id. Use a [step configuration](workflow-configuration.md#settings-of-a-step) when engines use different names for the same step.

Keep external skills in the repository so each change is versioned and reviewed with the workflow. A plugin manages its own skill versions outside the repository's control. Pair leaves skill installation and version management to the repository and engine.

The engine formats the invocation from `skill` and `args`. Put kind options in `with`. Use `prompt` to tell an external skill what to do and where to write. The step kind still determines its [result contract](workflow-kinds.md#the-result-every-step-returns).

### Include a workflow

A `uses` step expands before validation and execution. Steps of the included workflow are named `<include>/<step>`, so one file can be included twice under different ids. With `when` the include also gets an entry step named after it, which records the decision once in the run state; resume reuses it, and in a loop it is decided again each round. An include under a skipped outer include is skipped without evaluating its own `when`. For example, `shared.yaml` selects the output step:

```yaml
version: 1
name: shared
outputs:
  from: repair
steps:
  repair:
    kind: fix
  check:
    kind: generic
    skill: check
```

A caller can include it:

```yaml
steps:
  fix:
    uses: shared
    on-failed: stop
```

The expanded IDs are `fix/repair`, then `fix/check`. `outputs.from` selects `repair`. Without it the last step supplies outputs. `with` binds the included workflow's `params` (see Params below), and `on-failed` applies to the last step. Declare `interactive`, `when`, `gates`, `state`, `on-resume`, `escalate`, `timeout-minutes` and `retries` on included steps.

### Classify risk with the library

`classify-risk` is a shipped library workflow. `refine-story` and `review` no longer classify, and `with.classify` fails validation. Include it where the risk label should be set:

```yaml
steps:
  classify:
    uses: classify-risk
    with: { mode: reassess } # initial (default) or reassess
```

It expands to `classify/assess` (a `classify` step, skill `pair-capability-classify`) then `classify/publish` (a `labels` step replacing the `risk:` prefix). `initial` publishes the assessed tier. `reassess` classifies the PR diff and publishes the higher of the existing and assessed tier; a lower or equal tier changes no label. `assess` never writes a label. A `when` on a `risk:` label after the include finds its producer. A project file `.pair/adoption/tech/workflows/classify-risk.yaml` replaces the shipped one and `--dry-run` names it. Migration: a workflow with a bare `review` or `refine-story` step adds this include to keep classifying.

### Params

A workflow declares typed parameters, so one file serves many launches:

```yaml
params:
  provider: { type: string, default: team-review }
  rounds: { type: number }
  strict: { type: boolean, default: false }
```

Types are `string`, `number` and `boolean`. A param without `default` is required. A marker `${params.<name>}` is replaced before validation, so the engine never sees one. A marker that is the whole value keeps the param's type; inside longer text it is stringified. Markers work in text, options (`with`), conditions (`when`), `uses`, `skill` and file paths. They are refused in step IDs, `kind`, keys and step references (`needs`, `alias`, `until`, `return`, `on-resume`). `$${` writes a literal `${`; an unescaped marker naming an undeclared param is an error.

Values come from, in order: `--param name=value` (coerced to the declared type), `--params-file <path>` (JSON or YAML map, types must match), the default. An unknown name, a value of the wrong type or a missing required param fails before launch. An include binds only its own workflow's params with `with`; params do not leak into nested includes:

```yaml
# caller: pair run caller --card 1 --dry-run
steps:
  review:
    uses: reviewing
    with: { provider: team-review, rounds: 2 }
# the same expansion: pair run reviewing --card 1 --dry-run --param provider=team-review --param rounds=2
```

`--dry-run` prints the expanded steps for both forms. Runtime expressions and presets are not supported.

Includes may nest up to three levels; cycles, unknown names and workflow/skill name clashes fail validation. An include may introduce a loop outside a loop, but loops cannot nest, including through an include. Configuration can target expanded IDs such as `fix/repair`. `--dry-run` shows the expanded order; a run freezes it and warns on resume if an included source changes.

### Loop

```yaml
steps:
  rounds:
    kind: loop
    until: review
    max: 3
    escalate: { exhausted: stop }
    steps:
      review: { kind: review }
      fix: { kind: fix }
```

`until`, `max`, a non-empty child map and an exhaustion policy are required. Child IDs use `rounds/review` and `rounds/fix`.

The short form `until: review` completes the loop when the named step returns `ok`.
Its `max` and `on-max` are siblings of `until`. Use the object form to declare
ordered conditions and place the limit inside `until`:

```yaml
until:
  step: review
  condition:
    - when: { output: verdict, equals: approved }
      do: complete
    - prompt: |
        Has the blocking finding count grown after at least three follow-up
        reviews, or stayed unchanged for three consecutive comparisons?
      do: escalate
  max: 9
  on-max: escalate
```

`step` names a child of the loop, including a custom step. Each clause has one
`when` or `prompt` and one action. `when` compares a structured output of the named
child (or its `status`) with a scalar `equals` value. An absent output does not match. With `prompt`, `pair-cli run` passes
the current result and previous observations to the child's configured engine
and requires a boolean decision. An invalid decision fails the invocation.
The first matching clause wins. `complete` exits successfully and `escalate`
parks the loop for `--more-rounds`. If no clause matches, the workflow continues
the round unless it has reached `max`. At the limit it evaluates the observed
child first, then applies `on-max` before launching any remaining children.

In delivery, the first review provides the baseline. Each following review
verifies the preceding fix. The shipped maximum of three reviews allows up to two fixes.
Existing run checkpoints retain their frozen workflow.

An `ok` result from `until` exits the loop immediately. By default, a failed `until` makes its outputs available to following children. Another failed child spends the round. A blocked child or one that needs a decision parks at the same step and round unless its rule continues. When the loop exhausts its budget, `rounds.status` is `exhausted` and the last `until` outputs are retained. Extend a parked exhausted loop with `--more-rounds <n>`. Each child result lives under `steps/<loop>/<child>/round-<n>/result.json`.

### Steps the host runs

`gate`, `approval` and `merge` run no agent and spend no token: the host executes them. Their options are in the [kind reference](workflow-kinds.md).

```yaml
  checks:
    kind: gate
    with: { gates: [quality-gate], checks: [ci-green, head-unchanged], command-timeout-minutes: 20 }
  approve:
    kind: approval
    with: { question: Merge this PR? }
  merge:
    kind: merge
    with: { method: squash }
```

- **`gate`**: `gates` runs the selected Custom Gate Registry commands in the card worktree. With `head-unchanged`, local commands require a clean worktree at the reviewed commit before and after execution. `ci-green` waits up to `with.timeout-minutes` (30 minutes by default) for every required mechanical context on the PR head. The required contexts come from classic branch protection and active rulesets on the base branch. A pinned context requires a matching GitHub App. An access denial fails the check. When both inventories confirm that requirements are absent, the gate checks the reported non-`pair-*` contexts. Missing evidence stays pending. Other checks are `review-approved` and `prerequisites-done`.
- **`approval`**: parks and posts the PR number and full head SHA on the card. Resume with `--approve <card>`, `--reject "reason"`, a native PR review on the parked head, or a fresh card comment of the form `/approve #<pr> <sha>` or `/reject #<pr> <sha> <reason>`. An eligible PR author with solo approval enabled uses `/approve <sha>`. The platform verifies the actor and target.
- **`merge`**: requires matching review, gate and approval heads. A workflow that declares no `approval` step merges on matching review and gate heads. When it declares one, a skipped or missing approval refuses the merge. After GitHub confirms the merge, the host closes the story, cascades, confirms Done and cleans up the branch. On a closed card, only unfinished closure on that same merged PR and head can resume.
- **Head changes**: a workflow can declare an `on-resume` route for `head-changed` at the gate and `head-moved` at approval and merge. Shipped delivery declares none: its `base-current` check reports `update-required` when GitHub requires an up-to-date branch and the PR is behind its base. Only then does its `align` step run `pair-capability-align-pr`, then returns to the review loop. With a route, the next run fast-forwards a clean card worktree to the same PR's current head before repeating review, gates and approval. Dirty or diverged worktrees require reconciliation. A replayed review loop starts with a fresh configured round budget. Runs use their frozen definition, so a run started before the route was declared needs a restart to adopt it.

On a `gate` step, `with.command-timeout-minutes` limits each command. It accepts whole minutes from 1 to 120. When omitted, Pair uses `PAIR_GATE_TIMEOUT_MS` in milliseconds, with a default of 10 minutes. The dry run shows the value and source. A resume uses the frozen workflow and gate fallback. For the host command default, see [workflow configuration](workflow-configuration.md#the-file).

### Resolve base conflicts

By default, `align` aborts a conflicting merge and the run stops. To opt in for one workflow, add this step immediately after `align` and before approval. Use the same review loop ID as `align.return.step`. For a loop named `review-rounds`, replace `rounds` with `review-rounds`.

```yaml partial
  resolve:
    kind: generic
    skill: pair-capability-resolve-conflicts
    when: { output: align.result, is: [conflict] }
    return: { step: rounds, on-max: escalate }
    escalate: { failed: stop, blocked: stop, needs-decision: stop }
```

Keep both steps set to stop on failure. Only a verified `align.result` of `conflict` with a list of paths enters `resolve`. Other alignment errors stop the run. The resolver has its own allowance of two attempts per run. To change it, set a positive integer in `return.max` and keep `on-max: escalate`. If another conflict occurs after the last attempt, the workflow parks the card and comments with the unresolved paths.

A conflict in any lockfile or generated mirror parks the whole card without a push. For other conflicts, the agent merges the observed base into the PR branch and edits only the reported paths. Git must provide the `AUTO_MERGE` tree so the helper can distinguish those edits from clean merge changes. Leftover markers, extra edits or a moved ref prevent publication. The helper rechecks both refs and pushes with a lease on the PR head. If the base moves during the push, it withdraws the new head and restores the branch.

The run and card show the resolved paths. The new head starts a fresh review loop. Gates and approval run again before merge. To turn resolution off, remove the step and start a new run.

### `when` and `skipped`

```yaml
  approve:
    kind: approval
    when: { has: [risk:red, risk:yellow] }
  fix:
    kind: fix
    when: { output: review.verdict, is: [changes-requested] }
```

Card facts are read as the step is about to start. Conditions combine keys with AND and match any value inside a list. For an output condition use `<step>.<name>` or `loop/step.name` with `is: [...]`. The producer must appear first. An unmatched condition records `skipped` and the run continues. Validation refuses an input that only a skippable step produces.

## Step context and prompts

```yaml
steps:
  implement:
    kind: implement
    prompt: Check the examples against the acceptance criteria.
  review:
    kind: review
    context: fresh
```

- `fresh` gives the agent its structured inputs and omits the preceding handoff.
- `handoff` adds the optional Markdown from the last step that ran. Skips do not consume the handoff. Inside a loop this follows execution order, including across rounds and after a failed result that lets the run continue.
- `resume` continues the preceding agent session when the host and engine can reuse it. The message carries structured inputs and omits the handoff. If the session is unavailable, or the current step is relaunched after an interruption, the host uses `handoff` and prints the reason it records in run state.

Validation warns when resume is known to be unavailable or a review uses context other than `fresh`. Every agent can return an optional `handoff` string. The engine saves it as Markdown, including for failed results, and truncates it after 800 words with a note.

A prompt belongs in the workflow. The text stays literal and passes the host's prompt-safety check, as does any handoff added to the message. `file` resolves relative to the workflow file that declares it, so an included workflow reads its own files, and must stay inside the project root. `prompt-at` is not supported: use `prompt.at`. `at: before` puts instructions before the invocation, `with` joins them to the invocation line, and `after` puts them after the invocation and its inputs and options. The handoff follows those instructions. The kind's result contract always comes last.

## Agent timeouts and retries

```yaml
steps:
  implement:
    kind: implement
    timeout-minutes: 15
    retries: 2
    escalate: { blocked: stop }
```

`pair-cli run` stops the agent when its time cap expires. The idle watchdog still applies. The host reruns a process fault with the same prompt in the same worktree, preserving any partial changes. Each retry gets its own time cap and stays in the current loop round.

A transient fault (timeout, missing or invalid result, or a provider `Retry-After`) waits before the next attempt: 5 seconds, doubled each attempt, with jitter, up to 5 minutes (`engine.backoff` in `pair.config.json`). `state.json` records the wait on the step as `waitingForRetry` (`attempt`, `at`), and the wait is not a stall. The same delays apply to the automatic resume of a batch, where a waiting card holds no parallel slot. A `Retry-After` beyond the cap gets no new attempt. Other faults retry at once.

Process faults include a wall-clock timeout, idle timeout, crash, missing final message or invalid result. A valid `failed`, `blocked` or `needs-decision` result goes directly to escalation. A host interrupt leaves the step running for resume.

With `retries` declared, including `retries: 0`, exhaustion records `blocked` with reason `fault`. An invalid final result records `failed` with reason `invalid-result`. The step's escalation rules apply to that outcome. If `retries` is omitted, a missing final result keeps the existing `failed` / `no-result` route.

Recovered fault telemetry uses the engine, model and effort saved with the original attempt. Older fault records without an engine use `unknown`. Unrecorded model and effort fields are omitted.

The session host displays a warning when a delegated or interactive step declares either key. It executes the session attempt once and settles the final message it receives. To enforce a process time cap or retry budget, run the agent step with `pair-cli run`. On takeover, the session honors faults already persisted by the terminal and settles exhausted attempts without relaunching them.

The top-level keys apply to agent steps only. A host-run `gate` can still set `with.timeout-minutes` for its CI wait.

## Outcomes and escalation

| Outcome | Producer | Meaning and default |
| --- | --- | --- |
| `ok` | Step | Work succeeded. The run continues. A loop's `until` step ends the loop. |
| `failed` | Step or host | Work or verification failed. The default stops a top-level run as failed. Unconfigured loop children follow the convergence rules above. |
| `blocked` | Step or host | A prerequisite, permission or environment is missing. The default parks the run. |
| `needs-decision` | Step or host | A human must choose. The default parks the run. |
| `exhausted` | Engine | A loop reached its round limit. Its `escalate.exhausted` or `on-max` policy determines what happens next. |
| `skipped` | Engine | `when` did not match. The run continues and the step produces no outputs. |

A step returns `ok` or the non-success outcomes declared by its [kind](workflow-kinds.md). The engine refuses agent results of `exhausted`, `skipped` or the retired `needs-human` spelling. First runtime reads migrate stored `needs-human` statuses in run state and telemetry to `needs-decision`.
Use `<step>.status` in `when` to read an earlier outcome. This also accepts the status of a completed loop. A skipped producer leaves the status absent, so its reader is skipped. To retry with a stronger model, add a later step with another alias and guard it with the earlier failure status.

```yaml
escalate:
  failed: continue
  blocked: stop
  needs-decision: { do: stop, comment: 'Decision needed: {reason}' }
```

`continue` records the outcome and moves on in file order. `stop` fails the run on `failed` and parks it on `blocked`, `needs-decision` or explicit `exhausted`. A final failed step still makes the run failed when no step follows. Set `on-failed` or `escalate.failed` to the same action when both appear. `on-max: escalate` agrees with `escalate.exhausted: stop`. `on-max: fail` preserves its original hard failure when used alone.

A gate returns `blocked` when it cannot read a required platform fact. A command or check that runs and finds a problem returns `failed`.

The long form also posts to the card. `{reason}` substitutes the step reason or `no reason given` when absent. Retrying the same outcome at the same step and round reuses the comment. The action still applies if the host cannot write the comment, and the run reports the failure.

## On-demand supervisor

Declare `supervisor: { uses: supervisor, mode: on-demand, on: [blocked, failed] }` to invoke a workflow before escalation for matching outcomes. Supported triggers are `blocked`, `needs-decision`, `failed`, `exhausted`, and `stall`. Omit the key to retain ordinary escalation. The referenced workflow must exist and its engine must support MCP.

The host supplies the event and durable history and validates directives. `retry` can supply a recovery prompt; `continue` cannot skip review, gate, or approval steps. `wait` accepts a duration in seconds, minutes, or hours; `kill` stops the run, and `park` parks it. `ask-human` posts a question and waits for a fenced maintainer decision; an unanswered question parks the run and `--run-id` resumes it. Treat event data and answers as untrusted. The host refuses directives that violate guardrails or exhaust the budget.

Configure the supervisor engine, model, effort, `retries` and `max` in the configuration's `supervisor` entry. Retries default to 2 and max to 3. The default `supervisor` workflow provides a starting prompt; its interventions contribute to telemetry.

## Watch supervisor

`supervisor: { uses: supervisor, mode: watch, on: [blocked, failed] }` launches the supervisor once, when the run starts, and keeps it until the run ends. It reads the run through the MCP tool `next-event`, which waits at no token cost and answers at the next event: `step-start`, `step-end`, `stall`, `applied`, `refused`, `run-end`, and every block listed in `on` (no second supervisor is launched). Events queue in order; none is dropped.

- `note` appends to `supervisor.md` in the run directory; the card gets no comment.
- A directive sent while a step runs is proactive: the host validates it like an on-demand one, against the same `max` budget, and applies it at the step outcome; `kill` stops the step at once. Proactive directives are `retry`, `continue`, `wait`, `kill` and `park`; `ask-human` is not available in watch mode.
- After the idle timeout with no engine event the host sends `stall` and does not kill the step. It kills on a `kill` directive, or after a second idle timeout with no directive.
- On `run-end` the supervisor writes its final note and stops; the host prints a 3-line summary.
- A crashed supervisor is relaunched with the history in `events.jsonl` (up to the configuration's `retries`) while the run goes on; a resumed run relaunches it the same way.
- With telemetry on, the whole supervisor session, notes included, is one `supervisor` row summed into the run totals.

Watch mode follows one step at a time: the parser refuses `mode: watch` when two top-level steps can run together (no `needs` chain between them). Chain them with `needs`, or use `mode: on-demand`.

`mode: on-demand` keeps the per-event behaviour.

## Card assignment

When implementing a card directly, omit `$assignee` to claim an unassigned card as the authenticated runner. Use `$assignee=<login>` to assign that user or `$assignee=@me` to assign yourself, even if someone else holds the card. Use `$assignee=none` to leave assignment unchanged.

```text
/pair-process-implement $story=123
/pair-process-implement $story=123 $assignee=alice
/pair-process-implement $story=123 $assignee=none
```

In a workflow, `assign` applies when a step starts. `me` claims an unassigned card as the authenticated runner and skips a card held by another login. A login explicitly assigns that user, `none` leaves assignment unchanged, and `unassign` clears it.

For an `implement` step with no effective `assign`, the host uses `me`. The host checks ownership before applying the step's start state or launching the implementation skill.

In this `quick.yaml`, implementation inherits `me`, review assigns Alice, and the final gate clears assignment when it starts.

```yaml
version: 1
name: quick
assign: me
aliases: { build: { effort: medium }, judge: { effort: high } }
steps:
  implement: { kind: implement, alias: build }
  review: { kind: review, alias: judge, assign: alice, on-failed: continue }
  checks: { kind: gate, assign: unassign, with: { checks: [review-approved] } }
```

A configuration's step value takes precedence over its default, followed by the workflow's step value and then its default. The run prints the resolved value and source. This override leaves assignment unchanged at every step of the example. The command uses `pair` as a local alias for the installed `pair-cli` command.

```bash
pair run quick --card 123 --config-override '{"assign":"none"}'
```

See [workflow configuration](workflow-configuration.md) for configuration files and overrides.

## Rules

- YAML 1.2, declarative only: an anchor, an alias, a tag or a duplicate key is an error.
- An unknown version, top-level key, step key, kind or `with` key is an error. A kind is a shipped kind, `loop` or a [project kind](#project-kinds).
- An empty `steps` is an error.
- Every error names the file, the line, the key and the fix:

```text
quick.yaml:10: steps.review.kind: unknown kind 'deploy' — fix: use a shipped kind (implement, review, ...) or a project kind (none: add .pair/adoption/tech/kinds/<name>.yaml)
```

Version 1 rejects `args`, `context`, `prompt` and `goto`. File order governs routing.

## Validation

Validate a workflow by name or file without launching a run:

```bash
pair-cli workflow validate quick
```

`pair-cli run <workflow> --dry-run` also validates and previews the run's configuration. Validation has two parts.

| Part      | What is checked                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------- |
| Form      | The rules above.                                                                                  |
| Coherence | `skill` names an installed skill; a `generic` step has `skill` unless it includes a workflow with `uses`. |
| Coherence | Every input of a step is a launch argument (`--card`) or an output of an earlier step.            |
| Coherence | Every key under `with` is declared by the kind.                                                   |
| Coherence | Gate keys and `target:<name>` resolve through the Custom Gate Registry. Project-owned inline commands use `command:<shell line>`. |
| Coherence | A `gate` has `gates` or `checks`. Every `when.output` names an earlier step with the named output or `status`, and its operator fits the declared type; errors carry the predicate path, such as `when.all[1].not.gt (scan.severity)`. A loop and its `until` child cannot use `when`. |
| Coherence | Escalation keys and actions must be known. Explicit rules and shorthands must agree. |
| Coherence | Text under `args` and `with` must be short plain text without backticks, `$(` or line breaks.                 |

An error refuses the workflow. A warning does not.

| Warning | When |
| ------- | ---- |
| `on-failed: continue` on the last step | Nothing consumes the failure. |
| Unhandled return | A declared return has neither an escalation rule nor a matching shorthand. |
| Unreachable rule or status condition | The step cannot produce that outcome, or the condition cannot read it. |
| Card comment unavailable | The installed host lacks card-comment support. |
| Decision or block continued before merge | A `merge` follows with no prior approval step. |

## Worked examples

### Quick uses the default routing

A review that requests changes continues into the fix. [quick.yaml](workflow-examples/quick.yaml)

```yaml
version: 1
name: quick
aliases:
  build: { effort: medium }
  judge: { effort: high }
steps:
  implement: { kind: implement, alias: build, escalate: { failed: stop, blocked: stop, needs-decision: stop } }
  review: { kind: review, alias: judge, on-failed: continue, escalate: { blocked: stop, needs-decision: stop } }
  fix:
    kind: fix
    escalate: { failed: stop, blocked: stop, needs-decision: stop }
    alias: build
    when: { output: review.verdict, is: [changes-requested] }
```

### Escalating retries with another model

Only a failed first implementation starts the stronger implementation. [escalating.yaml](workflow-examples/escalating.yaml)

```yaml
version: 1
name: escalating
aliases:
  cheap: { engine: claude, model: claude-haiku-5-5, effort: medium }
  strong: { engine: claude, model: claude-opus-5-6, effort: high }
steps:
  implement:
    kind: implement
    alias: cheap
    escalate: { failed: continue, blocked: stop, needs-decision: stop }
  implement-strong:
    kind: implement
    alias: strong
    when: { output: implement.status, is: [failed] }
    escalate: { failed: stop, blocked: stop, needs-decision: stop }
  review: { kind: review, alias: strong, escalate: { failed: stop, blocked: stop, needs-decision: stop } }
```

### Converge takes a final pass after exhaustion

A decision can stop before the loop starts. Exhaustion selects the fallback. A final failure stops the run and posts a card comment. [converge.yaml](workflow-examples/converge.yaml)

```yaml
version: 1
name: converge
aliases:
  build: { effort: medium }
  judge: { effort: medium }
  strong: { effort: high }
steps:
  implement:
    kind: implement
    alias: build
    escalate:
      failed: stop
      blocked: stop
      needs-decision: { do: stop, comment: 'A choice is needed: {reason}' }
  rounds:
    kind: loop
    until: review
    max: 3
    escalate: { exhausted: continue }
    steps:
      review:
        kind: review
        alias: judge
        escalate: { failed: continue, blocked: stop, needs-decision: stop }
      fix:
        kind: fix
        escalate: { failed: continue, blocked: stop, needs-decision: stop }
        alias: build
        when: { output: rounds/review.verdict, is: [changes-requested] }
  last-chance:
    kind: fix
    alias: strong
    when: { output: rounds.status, is: [exhausted] }
    escalate:
      failed: { do: stop, comment: The fix does not converge after the final round. }
      blocked: stop
      needs-decision: stop
```

### Delivery skips approval and merge on a blocked gate

The example simulates a gate that reports blocked. Approval and merge start only when the gate succeeds. [delivery.yaml](workflow-examples/delivery.yaml)

```yaml
version: 1
name: delivery
steps:
  implement:
    kind: implement
    escalate:
      failed: stop
      blocked: stop
      needs-decision: { do: stop, comment: 'Decision needed: {reason}' }
  review: { kind: review, escalate: { failed: stop, blocked: stop, needs-decision: stop } }
  gate:
    kind: gate
    with: { checks: [head-unchanged] }
    escalate: { blocked: continue }
  approval:
    kind: approval
    escalate: { failed: stop, needs-decision: stop }
    when: { output: gate.status, is: [ok] }
  merge:
    kind: merge
    when: { output: gate.status, is: [ok] }
```

### Two reviewers on one head feed fix

`review-a` and `review-b` have no `needs` between them, so the host runs both at once on the same head. `fix` waits for both and receives their findings; each finding id is prefixed with its step id.

```yaml
version: 1
name: quick
steps:
  implement:
    kind: implement
  review-a:
    kind: review
    needs: [implement]
  review-b:
    kind: review
    needs: [implement]
  fix:
    kind: fix
    needs: [review-a, review-b]
```

## What a run leaves on disk

```text
.pair/working/runs/<run-id>/
  run.lock              one process per run
  workflow.yaml         the workflow, frozen when the run started
  kinds/<name>.yaml     the project kinds it cites, frozen with it
  state.json            step state, outputs, eligibility, session details, fallback and process faults
  steps/<step-id>/
    result.json         the validated result of the step
    handoff.md          optional Markdown kept for the next step
    output.log          the final message of the agent
```

`<run-id>` defaults to `<workflow>-<card>`. A step starts `pending`, becomes `running` when launched and ends with one of the recorded [outcomes](#outcomes-and-escalation).

A step's `attempts` array records its process faults with an attempt number, loop round when applicable, detail, exit code, signal, elapsed time in milliseconds and the last 20 stderr lines. The end-of-run output includes these diagnoses, and enabled telemetry records each fault on its own step-attempt row.

Loop children write the same artifacts under `steps/<loop-id>/<step-id>/round-<n>/`.

| When                                | What happens                                                      |
| ----------------------------------- | ----------------------------------------------------------------- |
| The run fails | The command prints the reason and exits `1`. |
| The run parks | The command exits `0` and prints the reason and resume command. |
| A stopped step resumes | The run starts at the stopped step and preserves earlier completed and continued outcomes. Use `--more-rounds` for a parked exhausted loop. |
| The workflow file changed meanwhile | The run uses the frozen copy and reports the change. |
| The run is complete                 | Nothing runs. `--restart` archives the directory and starts over. |

### Run progress

The workflows package calculates progress from the frozen, expanded `workflow.yaml` and saved `state.json`. The calculation accepts saved child states for fan-out and performs no file access.

- Expanded leaves count once, including parallel steps. Include entries add no units. Ordinary leaves count as complete in `ok` or `skipped`. Failed and parked leaves contribute zero completed units.
- A loop counts as one unit. It completes when its exit condition passes, it exhausts with `continue`, or its include skips it. A skipped loop has no round entry. The saved loop record supplies the round and maximum for other loops. Granting `--more-rounds` to a parked loop preserves progress. An escalation `return` can reopen completed work and reduce the count.
- A fan-out counts one unit per selected card, including before the children are created. A child contributes one completed unit when its group completes. A missing or unreadable child contributes zero completed units. An empty selection adds zero units. Child progress covers its group. The children’s out-of-group skips and the parent’s group placeholders add no units.
- Fan-out children record their creator’s run-directory ID in `parentRun`. A parent can reuse and count a child that matches the selected card, `fanoutChild`, and frozen workflow, including legacy children without `parentRun`.

`pair-cli run --json` includes `progress` with `done`, `total`, and `loops` on stage and card-end events when saved progress can be read. Each loop has a `step`, `round`, and `max`. An event without readable run data omits `progress`. A readable empty workflow reports zero of zero units.

For planned Fleet summaries, add the completed and total units of the known runs and divide those sums. Report unknown runs separately. A total of zero has no percentage. The Fleet runner and UI consume this contract in separate work.

### Eligibility between steps

Before a step starts, the host reads the card once through the PM adapter and compares `closed` and `assignees` with the facts from the start of the run. Steps that start together share the read. The check is read-only: it never stops a run, skips a step or writes to the tracker.

| Outcome | When |
| --- | --- |
| `eligible` | The card is open and keeps its assignees. Status, labels and added assignees never count. |
| `ineligible` | The card was closed (`fact: closed`), or an assignee was replaced or removed, or someone took a card that had none (`fact: assignee`, with `from` and `to`). |
| `unknown` | The read failed, the card was not found, or the run has no facts from its start. `error` holds the cause. |

- The run's own writes keep the card `eligible`: status changes, the step's `assign` and the close by a `merge` step. After an assignment the host reads the card once more and compares later steps with the new assignees.
- A step that launches again, such as a waiting approval or an interrupted step, is not a new boundary. Each loop round is one. A fan-out child compares its own card.
- `state.json` keeps the outcomes in `eligibility.boundaries`, one entry per started step with `step`, `round` in a loop, `at` and `outcome`. An `ineligible` entry adds `suggested: parked` and the `worktree` to keep. Runs saved without the field stay readable.
- `pair-cli run --json` adds `eligibility` to stage events. In a batch, an `ineligible` card lists the other unfinished cards in `continues`.
- `PAIR_RUN_ELIGIBILITY=off` removes the check.
