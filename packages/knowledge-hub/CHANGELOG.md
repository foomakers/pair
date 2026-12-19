# @pair/knowledge-hub

## 0.6.0-pre.5

### Minor Changes

- [#632](https://github.com/foomakers/pair/pull/632) [`a59fcf4`](https://github.com/foomakers/pair/commit/a59fcf43294049974b305176c0fd43c71cd3399f) Thanks [@rucka](https://github.com/rucka)! - delivery cycle: owner-approved correction of a wrong sealed oracle (`cycle-state approve-correction`, host-verified maintainer approval routed through the existing successor seal) and a preparation-failure report (refusal, worktree/branch, local vs pushed state, PR, recovery) on console and in the run directory.

- [`8619095`](https://github.com/foomakers/pair/commit/86190950e8446665631a370f431a1a52bb4b72d4) Thanks [@rucka](https://github.com/rucka)! - Share pair-next's adoption-driven control-state resolver with pair run. Ship the resolver in installed skills and the CLI bundle; preserve mapped-state precedence, DoR diagnostics, and out-of-process reporting.

- [`7c0ed20`](https://github.com/foomakers/pair/commit/7c0ed2063de43270c8175c722a55378bdf040e6b) Thanks [@rucka](https://github.com/rucka)! - Workflow profiles now resolve per-stage engines, models, effort and context across `pair run` and in-session skills. `run.defaults` and `run.agents` provide general and per-engine defaults beneath profile settings; runner commands and arguments are passed literally.

  Default profiles may be selected per execution engine. Host-gap remedies preserve the selected profile and compatible engine settings.

  Fresh dataset installs include six Claude/Codex profiles and seed per-engine medium defaults. Existing project config and customized profiles are preserved on install/update.

- [#631](https://github.com/foomakers/pair/pull/631) [`7649df3`](https://github.com/foomakers/pair/commit/7649df354f72fb0600346a9d721a34d18c28c164) Thanks [@rucka](https://github.com/rucka)! - Add `testing/test-strategy/fast-tests.md` and the report-only skills `analyze-test-speed` and `analyze-test-prune` (open a card only after an explicit yes).

- [`e229408`](https://github.com/foomakers/pair/commit/e229408413e975bd04a4acd6fd531691bd634a07) Thanks [@rucka](https://github.com/rucka)! - Keep story board membership, PR status, DoD, and epic content aligned through the bound PM adapters; add a report-only board audit with explicit repair. Update existing canonical and linked epic child checkboxes in place while preserving surrounding prose. Authorize PR board transitions by same-repository identity, a closing link or branch reference, and the triggering sender's current write permission. Exclude development authorization evidence from CLI installation. Scope board membership and status to the adopted view (GitHub project, Linear project view, Azure area path); converge closure without completion on the native close, writing a board column only when `not-planned-state` is adopted; initialize an empty status; link split PM ids through one `Refs:` line that must resolve to a card; read large backlogs page by page with errors free of card text; enumerate Azure Scrum and adopted story types; record each audit repair as a manual unblock in delivery telemetry. Resolve the GitHub board from `pm-project` (full title or number) or the one project linked to the repository, never from prose; derive PR-event transitions from every linked PR so a superseded unmerged PR never closes a card; read the PR listing once per audit; redact argv values from host errors; follow the adopted Azure Done state. Share one PR→card link grammar between the board workflow and every code host's `linkedPr`; report an unconfigured board as a skip with a notice instead of failing the job; keep board-resolution errors from resetting a card's status. Count only same-repository PRs as card links, and route external ids such as `AB#N` through `Refs:` only. A PR links at most one card: several distinct links are ambiguous and sync nothing. Report an ambiguous PR link as a `pr-link-ambiguous` gap instead of dropping the card.

- [`fba7b66`](https://github.com/foomakers/pair/commit/fba7b66a45d647db1cccfbd07c4d7564eae03901) Thanks [@rucka](https://github.com/rucka)! - Delivery cycle: process faults never block a run. Stop catalogue (class + scripted resume), publish-time contract identity check, process faults exempt from card budgets, `cycle-state.mjs reset-group`, driver auto-recovery (dirty stash, base sync by merge, dead dispatch, idle timeout, seal-not-pushed, gate flake). Part of [#641](https://github.com/foomakers/pair/issues/641).

  Publish refusals carry a typed `processFault`; `resolve` bounds process retries by `autoRecoveryRounds`; `base-sync --dir` guards the latest seal from the run directory and custody's `parent-not-base` names the sync step.

- [`dc26c52`](https://github.com/foomakers/pair/commit/dc26c52cfdcfca16d6baebfd0e5def9c843ce1ac) Thanks [@rucka](https://github.com/rucka)! - Delivery cycle: a maintainer's verified decision comment resumes a parked run ([#647](https://github.com/foomakers/pair/issues/647)). `cycle-state.mjs decisions` reads the card's and the PR's comments (one fenced `maintainer-decision` JSON block, parsed rigidly) and accepts only the adopted maintainer, authenticated by the host; `resolve` names every stop's `block` and consumes the newest decision for it (`decide`, `amend`, `override`, `reset`) — no `supersede` chain, no head move. Custody overrides are derived from verified override comments; a reset re-seals through the independent seal path. A finding overlapping a recorded decision parks `decision-conflict` before any preparation; a missing policy is read fail-closed, recorded as a contract assumption and an Assumption comment on the card. `pair run` picks decisions up before every resolve and prints the decision block. Breaking: `--maintainer` is no longer accepted by `apply-scope-decisions` and `approve-correction`.

- [#712](https://github.com/foomakers/pair/pull/712) [`92ed98e`](https://github.com/foomakers/pair/commit/92ed98eb96b92dd00f19e5a65afbdfe75eaf01c5) Thanks [@rucka](https://github.com/rucka)! - Workflows described in YAML, first slice: `pair-cli run <workflow> --card <id>` runs a workflow file of typed steps (`implement`, `review`, `generic`) one step at a time in the card's worktree. New package `@pair/workflows` (grammar v1, one validator, step kinds, the `next` / `record` engine, the dispatch message); `pair-cli` is its host. The workflow is validated before any launch (`--dry-run` validates and launches nothing); each step returns a JSON result checked against its kind (`invalid-result`, `no-result`); a `review` that answers `ok` with a blocking finding or the verdict `changes-requested` is refused as `invalid-result`, and a `failed` review carries its verdict, reviewed head and findings; a failed step exits 1, a step that needs a person parks the run with the resume command, `--restart` starts over; the run directory holds the lock, the frozen workflow and `state.json`. Ships the `quick` workflow (it names no gate, so it validates on any Custom Gate Registry; a project copy lists its own under `with.gates`), the grammar and kind references, and a unique `Key` column in the Custom Gate Registry, whose `Key` and `Command` cells are read as Markdown writes them (inline code without its backticks, `\|` as a pipe of its cell). `pair-cli run --card <id>` with no workflow name is unchanged.

- [`65e3850`](https://github.com/foomakers/pair/commit/65e3850d23fe31320b914b19b4098fd343612006) Thanks [@rucka](https://github.com/rucka)! - `pair run` telemetry traces every step live ([#661](https://github.com/foomakers/pair/issues/661)): a `start` record before each stage spawns, an `end` with outcome, cause, duration, tokens, effective model/effort/context and cost (tokens × the price table in `automation.md` `## Telemetry`, else `not measured`), run events (`recovery-round`, `park`, `halt`, `pr-opened`), one `end` on a signal or crash, and a synthetic `lost` end for orphan stages of a dead pid at the next run. The `card` record lists each stage and totals per runner and per model across runs. `telemetry:report` is per-card by default and takes `--by run|runner|model|step|epic|engine`. Schema versioned (`schema: 2`); legacy `stage` records read as `end`.

- [#722](https://github.com/foomakers/pair/pull/722) [`8c2cca0`](https://github.com/foomakers/pair/commit/8c2cca06a40739b00005d7da3768a5255208b77e) Thanks [@rucka](https://github.com/rucka)! - Add bounded workflow loops with round-aware state and telemetry, `--more-rounds` resume, and per-loop `max` configuration overrides.

- [`35f683b`](https://github.com/foomakers/pair/commit/35f683b4e69594facb9851b9392383c25809cff7) Thanks [@rucka](https://github.com/rucka)! - Workflow runs take a configuration: engine, model id and effort per step, chosen with `--config`, the `workflows` key of `pair.config.json` or `--config-override`, frozen in the run (`--reconfigure` replaces it). A workflow declares `aliases` (default engine, model, effort) that its steps cite with `alias`; a configuration defines them (`quick`: `build`, `judge`). Eight shipped configurations (six profile equivalents, base `claude` and `codex`); the key `telemetry`. The analysis script reads one run with `--run` even when another is unreadable, lists unknown token entries in a cost, and a failed run resumed without telemetry loses its closing record. A workflow run needs no `--autonomous`: the engine always runs with its own bypass arguments and only an escalation stops it; the flag is accepted and has no effect. The host sets the card's board state from the step kind through the adopted state mapping (implement, fix: In Progress; review: Review); the step key `state: <macrostate>|none` overrides it; the write is the adapter's membership, a read that confirms it, then the Status field read back; a failed write is a warning.

- [`c976d47`](https://github.com/foomakers/pair/commit/c976d473a669417fe72a4c61fcf75af497a0e15e) Thanks [@rucka](https://github.com/rucka)! - Run repository, user and plugin skills in workflow steps. Configure the skill name per step and engine, and pass text arguments through the engine's invocation format.

- [#731](https://github.com/foomakers/pair/pull/731) [`fd51a6e`](https://github.com/foomakers/pair/commit/fd51a6e0a8c3f2ebb8795668c9cd7ad83d49ed13) Thanks [@rucka](https://github.com/rucka)! - Add workflow authoring skill and grammar discovery commands.

- [`077a99e`](https://github.com/foomakers/pair/commit/077a99ef98173c6d06b8079a7cbc08a19a75957f) Thanks [@rucka](https://github.com/rucka)! - Run the YAML refinement workflow on selected cards with prerequisite scheduling, configurable parallelism, resumable outcomes and tracker read-back. Retire the Claude Code refinement batch script.

- [#725](https://github.com/foomakers/pair/pull/725) [`0b7b289`](https://github.com/foomakers/pair/commit/0b7b28919ae073b96477126e610af60d2122defa) Thanks [@rucka](https://github.com/rucka)! - Workflow kinds `gate`, `approval`, `merge` run by the host with no agent; key `when` and step state `skipped`; validator warnings for a `merge` without approval, review or head check; `quick` skips `fix` when the review is approved.

- [`ca7295a`](https://github.com/foomakers/pair/commit/ca7295a11c6f8ccdce9f5982cc1582496f648200) Thanks [@rucka](https://github.com/rucka)! - Run YAML workflows in a coding session with `/pair-workflow-run`. Interactive steps run in the conversation, ordinary steps use subagents, and gates, approvals and merges use the workflow host. Resume the same saved run in the session or terminal. The shared bundle validates and describes workflows and records measured or estimated session telemetry when enabled.

- [#714](https://github.com/foomakers/pair/pull/714) [`26a150b`](https://github.com/foomakers/pair/commit/26a150bd42bcb39e912bc9f9ee61536245a92402) Thanks [@rucka](https://github.com/rucka)! - Telemetry per step of a workflow run, switched on by flag: `pair-cli run <workflow> --card <id> --telemetry` writes `telemetry.jsonl` in the run directory, one record per execution of a step (identity, kind, host, engine, model, times, tokens, outcome, attempt) and one closing record whose totals are the sums of the step records. Every token count (`read`, `cached`, `written`) carries its `source`: `measured` from the engine's usage, `estimated` from the exchanged text for a host that cannot measure (a lower bound, `cached` unknown), or `unknown`. Off by default and with `--no-telemetry`; a record that cannot be written never fails a step. New read-only skill `/pair-capability-analyze-workflow-runs`: its script answers cost, time, passes, comparison and trend, each number with its origin, never comparing measured with estimated values; without a price row cost reads "not calculated". Also: `--restart` now starts over a run whose `state.json` cannot be read, and a workflow key named like an `Object.prototype` member (`constructor`, `toString`, `__proto__`) is refused as unknown.

- [`4b19287`](https://github.com/foomakers/pair/commit/4b1928769ecdbbc4d060b0d030d0edd106f5d645) Thanks [@rucka](https://github.com/rucka)! - Configure when workflow agents start fresh, receive a bounded handoff or resume the previous session. Reviews default to fresh context. Add literal instructions with `prompt` and position them with `prompt-at`.

- [`cffeb6c`](https://github.com/foomakers/pair/commit/cffeb6c8b5b21bfa3b92ef344a36338e3d15cd16) Thanks [@rucka](https://github.com/rucka)! - Ship delivery and full workflows with review convergence telemetry.

- [`817c5dd`](https://github.com/foomakers/pair/commit/817c5dd1a6f561cb42502894a4b8daadb3fcce38) Thanks [@rucka](https://github.com/rucka)! - Run delivery workflows over a root and configure a default workflow. Migrate legacy loop invocations to `pair run delivery --root <epic>`; removed loop flags and the `pair-loop` skill are no longer supported.

- [`0f2edfb`](https://github.com/foomakers/pair/commit/0f2edfb828bf0f246a99907ae2921193a212f55d) Thanks [@rucka](https://github.com/rucka)! - workflows: `brainstorm` step kind (interactive), `each: cards` fan-out over produced Draft stories, shipped `discovery` workflow (brainstorm, then refinement per card).

- [`e9fd9b5`](https://github.com/foomakers/pair/commit/e9fd9b51c3e2444d90081b9da5ab26ab118dc0d4) Thanks [@rucka](https://github.com/rucka)! - Set `timeout-minutes` and `retries` on workflow agent steps. Process faults can be retried in the same worktree and loop round. The run state, telemetry and CLI output carry the diagnosis for each fault.

- [`f9e2703`](https://github.com/foomakers/pair/commit/f9e2703fee466ea5fdab439629e8db0fc66d081a) Thanks [@rucka](https://github.com/rucka)! - Select a workflow configuration from card labels in `pair.config.json`. An explicit `--config` wins, followed by the first matching tier in file order, the workflow configuration and the default. The CLI prints the matching tier and saves the starting labels for resume. The shipped defaults map red, yellow and green to high, medium and cheap configurations for Claude and Codex. Cards without a matching tier keep their existing configuration choice.

- [#718](https://github.com/foomakers/pair/pull/718) [`fb0887e`](https://github.com/foomakers/pair/commit/fb0887e016cb03b73bdaa55f3bd9c5a79c010160) Thanks [@rucka](https://github.com/rucka)! - Add the `fix` skill and step kind, so `pair run quick` ends with the review findings resolved. Add the step key `on-failed`, and rename the step key `uses` to `skill`.

- [`0253cbb`](https://github.com/foomakers/pair/commit/0253cbbd409f4aafd5ef272e1b31cd1a7bc97bb0) Thanks [@rucka](https://github.com/rucka)! - Use YAML workflows for card delivery. Run `pair-cli run delivery --card <id>` or leave the workflow name out when `defaultWorkflow` is configured. Move stage settings to a YAML configuration selected with `--config`. The CLI reports the replacement for retired delivery flags for one release. Workflow telemetry is recorded per step when enabled with `--telemetry`.

- [`6b31a66`](https://github.com/foomakers/pair/commit/6b31a664fb3bb27849bc098b55519e35b6f42eb4) Thanks [@rucka](https://github.com/rucka)! - Add workflow classification steps and configurable embedded classification.

- [`52422cb`](https://github.com/foomakers/pair/commit/52422cbde5162fa36eb861e654bb6b0b68dd1f0d) Thanks [@rucka](https://github.com/rucka)! - Declare step kinds as adoption files (`.pair/adoption/tech/kinds/<name>.yaml`), cited with `kind: <name>`; document how to override, extend and remove a shipped workflow. A run freezes the cited kind files.

- [`4392f9f`](https://github.com/foomakers/pair/commit/4392f9fe4ed4e62cdea3066b0f55b388a5cc0e7f) Thanks [@rucka](https://github.com/rucka)! - Implementation claims unassigned cards for the authenticated runner, including bots. Cards held by another owner are skipped unless explicitly overridden, and batches continue with other cards. Card creation and refinement no longer apply the default assignee. Pull requests and maintainer decisions still use their adopted settings.

  Workflows can assign or clear ownership per step. Workflow configuration and CLI overrides take precedence, and `pair run` prints each effective value and its source.

- [`3dc2c3c`](https://github.com/foomakers/pair/commit/3dc2c3c4258b8514d75bee9547511dbd6e71c835) Thanks [@rucka](https://github.com/rucka)! - Declare workflow escalation with `continue`, `stop` and optional card comments. Route steps using earlier statuses, inspect fired rules in telemetry, and validate a workflow with `pair-cli workflow validate`. Includes updated workflow templates, references and examples.

- [`e1f0244`](https://github.com/foomakers/pair/commit/e1f0244fded2c6af4b2a702975b442057a3bd094) Thanks [@rucka](https://github.com/rucka)! - Workflow steps support `blocked` and `needs-decision`. Resuming saved runs migrates legacy step outcomes in state and telemetry. Step kinds declare their return cases for dispatch and the kind reference. Workflow conditions can read an earlier step's status.

- [`59ad70a`](https://github.com/foomakers/pair/commit/59ad70ad056525e11295d2d6aaca3844193a8897) Thanks [@rucka](https://github.com/rucka)! - Add on-demand workflow supervisors with guarded directives and human decisions.

- [`48a3877`](https://github.com/foomakers/pair/commit/48a3877253b811d1b708322c8df60a309d1a2816) Thanks [@rucka](https://github.com/rucka)! - Add `supervisor.mode: watch`: one supervisor for the whole run with `next-event` and `note` tools, stall events before the idle kill, proactive directives, relaunch and telemetry.

- [#798](https://github.com/foomakers/pair/pull/798) [`791b821`](https://github.com/foomakers/pair/commit/791b821ad69fde0d59889cc010f0d470fabaa4fe) Thanks [@rucka](https://github.com/rucka)! - Retain workflow telemetry after execution cleanup. Resumes append to the existing instance ledger and restarts create a new ledger. The CLI inventories, imports and verifies historical ledgers, while the analyzer deduplicates retained and legacy instances using their lineage. Workflows can choose a telemetry subdirectory. Free-theme brainstorming uses `telemetry/brainstorming/`.

- [#809](https://github.com/foomakers/pair/pull/809) [`94b3a29`](https://github.com/foomakers/pair/commit/94b3a296f20468e2b010021548ebba5999f175e9) Thanks [@rucka](https://github.com/rucka)! - Publish before-and-after screenshots for UI changes with capture SHAs and a replay command. Show available captures alongside per-side failure details. Refresh the Screenshots section while preserving unrelated PR text.

- [#810](https://github.com/foomakers/pair/pull/810) [`6fe7ae0`](https://github.com/foomakers/pair/commit/6fe7ae032346a16d451072e35e1894ffe1a54117) Thanks [@rucka](https://github.com/rucka)! - Publish one verified flow recap for new PRs that change a decision, transition, or handoff. Link every branch to pinned source. For existing GitHub PRs, propose a scoped edit for the maintainer to apply.

- [#813](https://github.com/foomakers/pair/pull/813) [`d09f051`](https://github.com/foomakers/pair/commit/d09f051b05b706a0a28386e4fef1e1c31cf93fbf) Thanks [@rucka](https://github.com/rucka)! - Link planned story decisions to Implemented pull request recaps and revision-pinned review findings. Keep finding evidence in the local report when the review round suppresses publication.

- [#817](https://github.com/foomakers/pair/pull/817) [`148804a`](https://github.com/foomakers/pair/commit/148804a4c71785efd124acdd4392bbcb5485da83) Thanks [@rucka](https://github.com/rucka)! - Select a reusable named capability provider map from a workflow review step. Dry-run shows the selected file and each resolved review binding before execution. Two shipped example workflows share a map so one binding edit applies to both reviews.

- [#819](https://github.com/foomakers/pair/pull/819) [`c1e0fa4`](https://github.com/foomakers/pair/commit/c1e0fa4eaee1f1503ca57215e411412ca9a51004) Thanks [@rucka](https://github.com/rucka)! - Configure versioned request and result prompts for a named review capability binding. Pair resolves the prompts before launch, validates the completed result against the slot contract, and records the installed skill and prompt revisions in the coupling review.

- [`c835416`](https://github.com/foomakers/pair/commit/c835416048a2b0a240a383f38a086d1e4bf1f442) Thanks [@rucka](https://github.com/rucka)! - Resume interrupted workflow runs automatically by stop reason: retry, credits cool-off or stay stopped, with a per-step budget. Add `--no-resume` to opt out.
  Let the CI fact read wait up to 3 minutes instead of 30 seconds when GitHub is slow.

- [#848](https://github.com/foomakers/pair/pull/848) [`b282258`](https://github.com/foomakers/pair/commit/b282258187a4e28b13d1b9951a5e71f152b7291a) Thanks [@rucka](https://github.com/rucka)! - Declare a step `prompt` as literal text or `{text|file, at}`; files resolve relative to the declaring workflow inside the project. `prompt-at` is removed: use `prompt.at`.

- [`86e5e49`](https://github.com/foomakers/pair/commit/86e5e496fd5f5c473f0117cd4eb5617c0e4cb6bb) Thanks [@rucka](https://github.com/rucka)! - Add `pair-workflow-run`, one generic Claude Workflow tool script that runs any pair workflow on one or more cards. The shared workflow script accepts `--host claude-workflow` on `start` and `resume` and records it per executed step.

- [#683](https://github.com/foomakers/pair/pull/683) [`d2fd61e`](https://github.com/foomakers/pair/commit/d2fd61e0fbff9b684cd65bc80d4ed669e7b7ca3f) Thanks [@rucka](https://github.com/rucka)! - Cycle worktrees use a repository-scoped default root. A top-level `pair.config.json.worktreeRoot` or explicit root selects a direct path; foreign Git worktrees stop for manual resolution.

- [#606](https://github.com/foomakers/pair/pull/606) [`cd2b380`](https://github.com/foomakers/pair/commit/cd2b3802bf37a84c7c5c081e451380004108bbe7) Thanks [@rucka](https://github.com/rucka)! - pair-loop: tier-1 in-harness fan-out via bound subagent realization (Codex root-level `--root` runs); ADR-021 amended

### Patch Changes

- [#824](https://github.com/foomakers/pair/pull/824) [`9406680`](https://github.com/foomakers/pair/commit/94066804a0bcacc42059f85de560ce520be037da) Thanks [@rucka](https://github.com/rucka)! - Clarify how refinement and PR classification attribute a change to its responsible subdomain. The bounded context template now identifies the owner of borrowed terms.

- [#609](https://github.com/foomakers/pair/pull/609) [`90d0651`](https://github.com/foomakers/pair/commit/90d0651b9aa88d80b14756f76264c1f72231374d) Thanks [@rucka](https://github.com/rucka)! - Publish PRs with tool-owned native story links and exact association readback. Preserve split cross-links and report unsupported or unverified linking.

- [#637](https://github.com/foomakers/pair/pull/637) [`a045fb9`](https://github.com/foomakers/pair/commit/a045fb9a476f7af08a69d9ea2bc9341ee073a2cc) Thanks [@rucka](https://github.com/rucka)! - run: a candidate whose tier disagrees with its risk labels is blocked with its reason (printed) instead of failing the whole selection; other eligible cards continue. classify: review context projects the final risk tier to the linked card with read-back, unconfirmed propagation reported.

- [#639](https://github.com/foomakers/pair/pull/639) [`46b48fe`](https://github.com/foomakers/pair/commit/46b48fe89ab2185e27809236ba22de5c4301f354) Thanks [@rucka](https://github.com/rucka)! - run --root / loop / implement: one dependency grammar (canonical field, line-start `Depends on #N`, `Blocked by #N`); dependency-blocked cards are excluded before preparation, unrecognised declarations fail closed with repair guidance.

- [#682](https://github.com/foomakers/pair/pull/682) [`23d1fec`](https://github.com/foomakers/pair/commit/23d1fecb93526a10d903c80369df28d0d37add80) Thanks [@rucka](https://github.com/rucka)! - Retry transient host reads, including connection resets and I/O timeouts, up to four attempts within 30 seconds. Reconcile uncertain marker writes and merges by read-back; park exhausted delivery cycles with a resume token instead of discarding stage work.

- [`3337880`](https://github.com/foomakers/pair/commit/33378806b960855cd2f19e45b07df0c485818b5b) - `FileSystemService` gains `appendFile` and the sync primitives migrated code needs (+ in-memory double). Ordinary `fs` use in pair-cli, website, dev-tools and knowledge-hub tools now goes through it. New root gate `direct-fs:check`: every direct `fs` dependency needs an exact-path reasoned-exception entry in `docs/engineering/direct-fs-inventory.json`; unlisted, stale, unresolved or `deferred-migration` entries fail.

- [`6cf14ae`](https://github.com/foomakers/pair/commit/6cf14aee12c58cf888971a62b5cf95e6993b841e) Thanks [@rucka](https://github.com/rucka)! - run: codex converges like claude — repair attempt numbers derive from the red-spec handoff count (no stale-write), failed-attempt strays are stashed before prepare attempt > 1, seal adds the prettier ignore entry for RED manifests, codex final result is read from `--output-last-message` when the stream's last message is not the result JSON, instruction-style packets state the role `tools:` allowlist, prepare carries the validator's enumerate-first checklist, opt-in `PAIR_CODEX_HOME` isolates codex from user skills/MCP config.

- [#818](https://github.com/foomakers/pair/pull/818) [`b979240`](https://github.com/foomakers/pair/commit/b97924068374f15ab80c1e726f170829c61ee9e5) Thanks [@rucka](https://github.com/rucka)! - Fix pull request alignment failing with `git ls-files failed` on worktrees whose ignored files (for example `node_modules`) list above 1 MiB. A git spawn error is now named in the reported reason.

- [#820](https://github.com/foomakers/pair/pull/820) [`fe576f1`](https://github.com/foomakers/pair/commit/fe576f1f9e383ed2dbf56affb2ffbfc91ad5ebd4) Thanks [@rucka](https://github.com/rucka)! - Shorter descriptions for seven skills (next, implement, publish-pr, classify, record-decision, refine-story, plan-epics): −586 description bytes, bodies unchanged, trigger evals measured before and after.

- [`e556077`](https://github.com/foomakers/pair/commit/e556077d93e93615fa50e47b6944362169beb364) Thanks [@rucka](https://github.com/rucka)! - Delivery cycle follow-ups ([#641](https://github.com/foomakers/pair/issues/641)): `verify-chain --base` accepts a ref (resolved to its merge-base sha) for a PR-entry first review; `supersede` reads the run's own PR, so a PR-entry run never restarts at `implement a0`; a preparation refused `unprovable`/`split-required` re-reviews a PR head moved by an out-of-cycle commit; a maintainer `preparation-waiver` (host-verified, via `approve-correction`) waives an `unprovable` flake finding without touching custody. Repo: hooks scrub inherited `GIT_*`; prettier wrappers honour the root `.prettierignore` (sealed RED manifests).

- [`24b801b`](https://github.com/foomakers/pair/commit/24b801b138b84ad4288e94e5608fcb3976f0b575) Thanks [@rucka](https://github.com/rucka)! - Record manual in-session delivery steps (`pair-cli telemetry step|card`, `source: manual`) and correct the card outcome; card spend split by source, overlap counted once.

- [`35f683b`](https://github.com/foomakers/pair/commit/35f683b4e69594facb9851b9392383c25809cff7) Thanks [@rucka](https://github.com/rucka)! - The card state set by a workflow step only moves forward (a card in Review stays in Review through `fix`). Base configuration `claude` judges on Sonnet medium; `claude-cheap` and `codex-cheap` build and fix on the lightest model.

- [`716d3a3`](https://github.com/foomakers/pair/commit/716d3a3de24b0d217c76e1b7b682fdbb97ba0138) Thanks [@rucka](https://github.com/rucka)! - Recover validator outcomes, remediation preparation, failed seals and publication diagnostics while preserving sealed evidence. Reject recovered preparation heads that omit the reviewed commit and preserve mismatch diagnostics when recovery refuses.

- [`ef7e933`](https://github.com/foomakers/pair/commit/ef7e933b31fac9c99c26f25705213389df0ba544) - cycle: a custody override survives a reset that archived its block; a `.github/workflows/**` commit above a doc seal is the overridable `manual-infra-commit` (other code stays `doc-code-change`); `resolve` moves superseded-epoch handoffs of the dispatched phase to `reset-<date>-*` and logs them; `pair run` takes a per-card `<runDir>/run.lock` (a second run from another checkout or under an adopted run id exits `run-locked` with pid and host; from the same checkout the card lock still skips it `run-in-progress`; dead same-host pid taken over); a failing remote check of the obligation's gate on the PR head replaces a local `unprovable` refusal with `remote-check-failed` (check, sha, url).

- [`031caa1`](https://github.com/foomakers/pair/commit/031caa1901ceaba7dffcac2e478c6ec2c8b859c3) Thanks [@rucka](https://github.com/rucka)! - Recognize Oxlint diagnostics in RED snapshot package lint and use Oxlint for the Pair workspace lint commands.

- [#736](https://github.com/foomakers/pair/pull/736) [`a254646`](https://github.com/foomakers/pair/commit/a254646a42262cd6b84e799d08f17a5bafc3c483) Thanks [@rucka](https://github.com/rucka)! - Expand reusable workflows before validation and execution, including preview and frozen resume.

- [#739](https://github.com/foomakers/pair/pull/739) [`b030bc4`](https://github.com/foomakers/pair/commit/b030bc4bef88a2f8f6799e377e52e78318c356d3) Thanks [@rucka](https://github.com/rucka)! - `/pair-capability-write-issue` no longer assigns a card on create: `default-assignee` applies on update and to pull requests; cards are assigned when development starts.

- [#808](https://github.com/foomakers/pair/pull/808) [`5da73b3`](https://github.com/foomakers/pair/commit/5da73b3a4351fd11adfa98c238940e6f1cf285e4) Thanks [@rucka](https://github.com/rucka)! - Document 47 process capability slots, their built-in providers and absence behavior. Define the versioned provider contract and walk through review coupling with the built-in and an installed local adapter.

- [#814](https://github.com/foomakers/pair/pull/814) [`fc5fce5`](https://github.com/foomakers/pair/commit/fc5fce5453819c7f488bcd9f5fda20e84dcbea03) Thanks [@rucka](https://github.com/rucka)! - Select an installed coupling assessor through project adoption or a review invocation. Review validates the selected provider and reports its binding source with its verdict and findings.

- [#815](https://github.com/foomakers/pair/pull/815) [`8910e4d`](https://github.com/foomakers/pair/commit/8910e4d0b75f4cac593f3f8b1ac62beaf2fd8eb7) Thanks [@rucka](https://github.com/rucka)! - Resolve installed capability providers at process call sites and validate their results before handing work to the next step. Diagnostics identify invalid bindings, provider failures and incomplete outputs. Each caller retains its gates and its documented behavior when the unconfigured default is absent.

- [#857](https://github.com/foomakers/pair/pull/857) [`7e9afe9`](https://github.com/foomakers/pair/commit/7e9afe923a027e3693504575ef8b08a71573a997) Thanks [@rucka](https://github.com/rucka)! - workflows: a `classify` step declares one source (script, prompt or skill) and its outputs, stored under its step id; the host runs scripts with JSON on stdin and stdout; a rejected agent result is retried with its per-field validation detail. The kind writes no label: shipped `refinement` classifies during refinement.

- [#858](https://github.com/foomakers/pair/pull/858) [`f69c7b8`](https://github.com/foomakers/pair/commit/f69c7b8d9af844d63c8f3341e82b8c4bfd36b79c) Thanks [@rucka](https://github.com/rucka)! - workflows: a step `when` combines `all`, `any` and `not` with card filters and typed output predicates (`is`, `gt`, `gte`, `lt`, `lte`, `exists`); a missing output is unknown, and only a true condition runs the step.

- [#859](https://github.com/foomakers/pair/pull/859) [`b844369`](https://github.com/foomakers/pair/commit/b8443691dc6c61102f6b3ea32d16d8c9c73ce409) Thanks [@rucka](https://github.com/rucka)! - workflows: step order is inferred from the outputs a step reads in `inputs` and `when`; dependency cycles fail validation; a new loop round resets the body outputs.

- [#860](https://github.com/foomakers/pair/pull/860) [`0c9dab4`](https://github.com/foomakers/pair/commit/0c9dab40c9e2708604453701e65f4bea1dfe40ca) Thanks [@rucka](https://github.com/rucka)! - workflows: a `when` gate on an include applies to the whole included workflow.

- [#861](https://github.com/foomakers/pair/pull/861) [`8c28026`](https://github.com/foomakers/pair/commit/8c280269efc6d2bf3ddb2c06f5f903c89fe8c76f) Thanks [@rucka](https://github.com/rucka)! - workflows: simulate routing with dry-run.

- [#862](https://github.com/foomakers/pair/pull/862) [`0fad8bc`](https://github.com/foomakers/pair/commit/0fad8bcffa52902c20b889a25d8fff52eb70c85f) Thanks [@rucka](https://github.com/rucka)! - workflows: record and explain why each `when` ran or skipped a step or include, in state, telemetry, monitor and report.

- [#865](https://github.com/foomakers/pair/pull/865) [`191d273`](https://github.com/foomakers/pair/commit/191d2737f2325960395e691028e1ebacb1995125) Thanks [@rucka](https://github.com/rucka)! - Publish workflow grammar, step kind, and library reference documentation with runnable examples.

- [#851](https://github.com/foomakers/pair/pull/851) [`542968d`](https://github.com/foomakers/pair/commit/542968d71112a3a94f1de6d5f5cafb0f59eeb07a) Thanks [@rucka](https://github.com/rucka)! - workflow-run: --root selects cards for any workflow; in-session selection via shared @pair/workflows module.

- [#866](https://github.com/foomakers/pair/pull/866) [`e483580`](https://github.com/foomakers/pair/commit/e4835809dbe3f5fe4339dfe377f3435133af8a81) Thanks [@rucka](https://github.com/rucka)! - Correct dry-run routing for conditional workflow includes.

- [#743](https://github.com/foomakers/pair/pull/743) [`ac7d015`](https://github.com/foomakers/pair/commit/ac7d0156f0013020af7a0eaea1743082ebc42db0) Thanks [@rucka](https://github.com/rucka)! - Preserve card assignment when updating an issue without an explicit assignee.

- [#630](https://github.com/foomakers/pair/pull/630) [`3c0e489`](https://github.com/foomakers/pair/commit/3c0e489e3253d2e5ebafd23375671451803e4ad3) Thanks [@rucka](https://github.com/rucka)! - publish-pr: PR title honors explicit `## Naming & References` rules over template examples, updates the title of an existing PR and reads the host title back; template or KB default applies when adoption is silent.

- [`70f030d`](https://github.com/foomakers/pair/commit/70f030d894274cd39bab6e9afd33d3406bde73e5) Thanks [@rucka](https://github.com/rucka)! - Improve delivery recovery for blocked cards and exhausted review loops. Show the current status inline and keep detailed process diagnostics in verbose output.

## 0.5.2

### Minor Changes

- [`e1707f9`](https://github.com/foomakers/pair/commit/e1707f937dc48eb140e08a083224a24d85551798) Thanks [@rucka](https://github.com/rucka)! - Contract-gap revision seals deterministically: `seal` derives `changedRows` from the diff (union), auto-reattests a witness unchanged at HEAD (`witness unchanged at head`), reclassifies a red witness already green at head as a control; `publish` runs the adopted `format-command` on artifacts and restamps their digests.

- [`6d53c19`](https://github.com/foomakers/pair/commit/6d53c192b26d9544acd94e1263dd9cae6bef63df) Thanks [@rucka](https://github.com/rucka)! - Linear PM adapter: with `pm-tool: linear` (and `code-host: github`) the delivery cycle and the unattended loop read and write Linear issues through its GraphQL API (`LINEAR_API_KEY`, `linear-team`, `## State Mapping`). Card ids are `ENG-123` or the issue URL. Labels resolve to the issue team's or a workspace label, never another team's.

- [`b167de2`](https://github.com/foomakers/pair/commit/b167de27a9c33a9b0bfd9c026c619ba6b855c56b) Thanks [@rucka](https://github.com/rucka)! - `pair-cli run` shows live per-card progress: on a terminal each card keeps one line rewritten in place (id, title, stage `prepare` → `implement` → `review` → `fix N/max` → `merge`, PR, elapsed, then `✔ merged` / `⏸ awaiting-human` / `⚠ escalated` / `✖ failed` / `? unknown` when the engine returned no readable card status), with one row per card under `--parallel`. A finished card's line is printed once above the live rows, which show only running cards and never grow past the terminal height. Without a terminal you get one timestamped line per event. `--json` prints the events as NDJSON, `--quiet` gives back the old output, `--no-color` and `NO_COLOR` turn colors off.

  The audit file is written live: a `loop-start` line before the first selection, then one JSON line per event, so you can `tail -f` it and a killed run keeps its trail. The banner prints the absolute audit path; the end summary lists cards merged / parked / failed / unknown and how many eligible cards are left.

  The run outcome is now truthful: a workflow HALT, a background workflow cut before it finished, or an idle timeout exits non-zero instead of reporting `success`. A run is stopped only after 30 minutes with no engine event (`--idle-timeout`, `## Stop Predicate` `idle-timeout:`, `pair.config.json` `engine.idleTimeout`); `--iteration-timeout` becomes an opt-in total cap with no default. Both timeouts accept at most 2147483 seconds. `claude` runs with `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`.

  With the `claude` engine, live stages come from the stage agents of Claude Code's `task_progress` events: a background workflow's log lines never reach `claude -p` output.

  Also in this release:
  - One live row per card for the whole run, `--card` included: the preparation flows into the cycle on the same row, a finished card keeps it and a re-driven card reuses it; the row shows the current step in plain words (`writing tests · try 2`, `coding · <task>`, `reviewing · round 2`, `waiting for CI`) and the PR number once known.
  - A quiet terminal: the driver's technical lines, child output and the loop banner move to the audit and the new `--verbose` flag; a card's notes become its row's detail, never a new line.
  - The loop shows one status row: `Checking for cards (…)…` while it selects, `Waiting for new cards — next check in 10m` while idle.
  - The loop drives each card's cycle in its own process (no nested `pair-cli run`); a card never draws a second live block, its stderr is relayed like stdout, and rows are drawn with auto-wrap off so a wide row is clipped, never duplicated.

- [`9502db6`](https://github.com/foomakers/pair/commit/9502db600aec74adf02fe15fe7b557d0503f08aa) Thanks [@rucka](https://github.com/rucka)! - `pair run` recovers instead of parking or exiting ([#575](https://github.com/foomakers/pair/issues/575)): a merge-time tier gate that comes back red is re-run once on the same reviewed head after `worktree-setup-command`, then routed to the fix stage with the failing gates as findings (or parked `needs-human` once `maxFixRounds` is spent); a durable failure recorded on a PR or base head that has since moved is stale and retried; a review on a head that is no longer the PR head is re-verified; a branch that conflicts with its base is synced mechanically (`Pair-Base-Sync` trailer, checked by custody; a generated mirror takes the side its dataset source took); a failed CI run is re-run once; prerequisites are read deterministically through the PM adapter (`blocked by #<id> (<reason>)`, fail closed; only an issue closed as completed counts as merged). Budgets `autoRecoveryRounds` (default 5) and `maxFixRounds` (default 10, was 3) are `## Autonomy` keys; a spent budget parks the card `needs-human: <reason>` and the run continues; a new run lists earlier exclusions and re-evaluates them.

  Also in this release:
  - CI still red after its re-run goes to the fix stage with the failing checks and their log tail as findings.
  - A preparation refused for a dirty story worktree stashes the stray files (`pair-recovery: …`, kept) and retries; a validation stopped with `seal-not-pushed` is dispatched again; the seal push is no longer killed by a pre-push hook printing over 1 MB.
  - `autoRecoveryRounds` counts only the rounds since the last step that advanced; a durable failure (`failed-preparation`, `failed-contract`…) is driven again once the base or the PR head moved.
  - A GREEN that a gate rejects on a path outside its fixScope reports `contractGaps`; `resolve` routes a revision of the group's contract that may widen the scope by exactly those paths.
  - `implement-phase` resumes the story's own uncommitted work left by an interrupted attempt instead of stopping on it.
  - Generated mirrors are never a contract gap: custody judges a mirror byte-identical to its dataset file by its origin, and `pnpm mirrors:regenerate` also copies the workflow suites into `.claude/workflows/`.

- [`b85513c`](https://github.com/foomakers/pair/commit/b85513c30cec03f5c8a38e67aac77d17bb550222) Thanks [@rucka](https://github.com/rucka)! - Autonomy presets (`preset: full | escalate-red | supervised | custom`, `pair run --preset`), gate values renamed `hold-always | hold-never | hold-when` (bare forms deprecated aliases), `filter: *` for the whole backlog, `merge: hold-never` waives the red explicit approval, no `max-iterations` ⇒ the loop runs to a natural stop, `## Working Cleanup` sweep at `pair run` start, `.pair/working/` added to `.gitignore` on install/update, automation template + bootstrap preset step + `/pair-assistant` legacy migration.

  A `--preset` argument beats every adoption key (legacy `## Eligibility` / `## Auto-Advance` included); only an explicit argument key beats it. With no `--preset`, the adoption applies as declared.

  Also in this release:
  - `--parallel` is optional on the loop: `--watch`, `--preset`, `--until`, `--prepare`, `--merge` and `--predicate` with `--root`/`--filter` run one card at a time.
  - `--watch` stays on: an idle poll never spends the iteration cap (only an iteration that ran a card counts), so a loop waiting for new cards or for a human runs until Ctrl-C or the Stop Predicate.

### Patch Changes

- [`ea2ac5a`](https://github.com/foomakers/pair/commit/ea2ac5a098c721cb027af0a11dc5455b545600bf) Thanks [@rucka](https://github.com/rucka)! - [[#572](https://github.com/foomakers/pair/issues/572)] Unattended loop works with any adopted PM tool: `filesystem` PM adapter (state = folder + Status line, labels line, marker comments, worktree-committed writes, merge-time epic cascade); opaque card ids validated by the bound adapter's `parseCardRef`; card reads (`cycle-state.mjs card`, `whoami`) replace `gh issue` in batch prompts, pair-next and pair-cli.

- [`e64ab51`](https://github.com/foomakers/pair/commit/e64ab51bcf5fc90fb6c2729918edeb7659d93116) Thanks [@rucka](https://github.com/rucka)! - Review: one stale-docs finding lists every outdated location ([#582](https://github.com/foomakers/pair/issues/582)). The review-phase skill runs a stale-claim sweep (whole PR diff + repository docs, the specific claim, not the topic) before writing a documentation finding and lists every location in that one finding — a generated mirror as `<mirror> ← <dataset path>`, fixed at the source; a later hit joins the same finding id. `cycle-state.mjs` refuses a `doc` group whose `allowedPaths` miss a listed location (`finding-location-outside-scope: <id>: <path>`; a directory covers its children, a generated mirror is exempt only when its source is in scope), so the green fix covers every place in one round.

## 0.5.1

## 0.4.3

## 0.4.2

## 0.4.1

### Patch Changes

- c53b8cf: Release v0.4.1 — Website, Docs & Brand Identity

  ### Website
  - **Landing page** with brand identity, demo video, and accessible design
  - **Full-text search** powered by Orama (client-side, zero external deps)
  - **Vercel hosting** with automatic preview deploys on PRs

  ### Documentation
  - **Getting Started** guides for solo devs, teams, and organizations
  - **4 tutorials**: first project, existing project, team setup, enterprise adoption
  - **6 how-to guides**: CLI workflows, install from URL, customize KB, adopter checklist, troubleshooting, update links
  - **Reference**: CLI commands, 31 skills catalog, KB structure, configuration
  - **Customization**: how to adopt pair, customize templates, scale to teams and orgs
  - **Developer Journey**: step-by-step from induction to execution
  - **Integrations**: Claude Code, Codex, Cursor, GitHub Copilot, Windsurf
  - **PM Tools**: Filesystem, GitHub Projects, Linear
  - **Contributing**: dev setup, architecture, skills authoring, KB guidelines, release process
  - **FAQ**: 22 answers across 6 categories

  ### CLI
  - **llms.txt support**: auto-generates `.pair/llms.txt` on install/update; website serves `/llms.txt` and `/llms-full.txt` for LLM-friendly discovery
  - **New branding**: pair logo and tagline shown on every CLI command

  ### Fixes
  - Search now works correctly on all docs pages
  - Navigation no longer loops on section index pages

## 0.4.0

## 0.3.0

### Minor Changes

- ba651dd: Prepare release `0.3.0`.

  Highlights:
  - Install KB from URL, local ZIP, or local directory with resume support,
    progress reporting, and SHA256 validation.
  - Add `pair package` command to create validated KB ZIP packages with manifest
    and checksum generation for distribution.
  - Introduce `pair update-link` command to validate and convert KB links
    (relative/absolute) and provide CI-friendly dry-run and verbose modes.
  - Separate KB dataset release workflow and auto-download/cache manager
    for runtime KB consumption.
  - Multiple UX and reliability improvements: retry logic, TTY detection,
    streaming downloads, and improved error messages.
  - Minor fixes.

  This release is backward compatible and focuses on KB distribution and
  packaging features for adopters and teams managing private KBs.

## 0.2.0

### Minor Changes

- # Release v0.2.0 - Enhanced CLI Distribution & Documentation

  ## 🚀 New Features

  ### GitHub Packages Publishing Support (#20)
  - **CLI Distribution**: Added automated publishing to GitHub Packages registry
  - **Release Automation**: Complete CI/CD pipeline for packaging and publishing
  - **Package Validation**: Comprehensive smoke testing for published artifacts
  - **Token Authentication**: Proper GitHub Packages authentication and permissions

  ### Enhanced Knowledge Hub Organization (#35)
  - **3-Level Guidelines Structure**: Reorganized guidelines into infrastructure, quality-assurance, technical-standards, and user-experience
  - **Comprehensive Documentation**: Added detailed guidance across all technical areas
  - **Improved Navigation**: Updated internal links and documentation structure
  - **Quality Assurance**: Added PR QA checklist and audit reports

  ## 📚 Documentation & Support (#24)

  ### Complete Support Infrastructure
  - **Installation FAQ**: Categorized troubleshooting for common installation issues
  - **Support Documentation**: Clear escalation paths and contact information
  - **Diagnostic Tools**: Automated environment diagnostic script (`scripts/diagnose-install.sh`)
  - **Platform Coverage**: Comprehensive guidance for macOS/Linux/Windows permission issues
  - **Environment Management**: Support for nvm/volta Node version conflicts
  - **Network Issues**: Offline and network-restricted installation options

  ### Enhanced CLI Documentation
  - **Updated README**: Added comprehensive Support & FAQ sections
  - **Getting Started**: Improved documentation and links in root README
  - **Link Validation**: Extended CI workflow for documentation link checking

  ## 🔧 Technical Improvements

  ### CLI Enhancements
  - **Diagnostic Logging**: Added `PAIR_DIAG` environment variable for troubleshooting
  - **Release Detection**: Improved knowledge-hub dataset path resolution
  - **Error Handling**: Better error messages and diagnostics
  - **Configuration**: Enhanced config validation and loading

  ### Development Workflow
  - **Automated Publishing**: GitHub Packages integration in release workflow
  - **Quality Gates**: Comprehensive testing and validation pipeline
  - **Artifact Verification**: Smoke testing for both manual and npm artifacts

  ## 🏗️ Infrastructure

  ### Package Management
  - **Registry Configuration**: Added GitHub Packages publishConfig
  - **Metadata Validation**: Enhanced package.json with proper registry settings
  - **Distribution Modes**: Support for both manual ZIP and npm package distribution

  This release significantly improves the CLI distribution infrastructure, provides comprehensive user support resources, and establishes a robust foundation for future development with enhanced documentation and automated publishing workflows.

## 0.1.0
