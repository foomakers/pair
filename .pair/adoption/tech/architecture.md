# Architecture

- The system is designed for a small team and rapid development.
- Architecture supports desktop usage only.
- All components are self-hosted unless external services are required for LLM or vector database functionality.
- Data storage and retrieval for Retrieval-Augmented Generation (RAG) is provided by Supabase.
- Local LLM models are supported via Ollama for RAG use cases.
- Bash scripts are used to coordinate and simplify the execution of AI assistant processes.
- All data is handled in lightweight fashion; no large-scale processing is required.
- No compliance or integration requirements are adopted.
- No formal scalability or performance constraints are adopted.
- No external integrations are required for initial release.
- The `@pair/workflows` interpreter owns YAML grammar, validation, step kinds, `next`, `record` and dispatch messages. File access goes through a host-supplied port. Its import guard keeps filesystem, process, Git and PM access at the host boundary. Shared locking and worktree preparation live in separate host entry points. `apps/pair-cli` uses them for `pair-cli run <workflow>` ([ADR-031](adr/adr-031-workflows-package-and-hosts.md), [ADR-032](adr/adr-032-step-kinds-contracts-and-result-collection.md)).
- Workflow kinds declare their result cases. YAML steps declare their escalation actions and status conditions. The engine applies those rules in file order and sends card comments through the host. See [ADR-037](adr/adr-037-workflow-escalation.md). A project declares further agent kinds as data files: [ADR-040](adr/adr-040-project-kinds-as-adoption-files.md).
- On-demand workflow supervisors receive events and request directives through an MCP stdio bridge to a host-owned, authenticated local IPC endpoint. The host validates guardrails and budget, applies effects, and records history; the interpreter remains independent of process and PM access. Existing escalation remains the fallback. See [ADR-038](adr/adr-038-supervisor-mcp-protocol.md).

## Workflow execution

- Pair YAML is the only supported workflow source. [#847](https://github.com/foomakers/pair/issues/847) will separate source parsing from a validated execution plan shared by dry-run, execution and resume. See the [workflow format decision](../decision-log/2026-12-15-workflow-source-formats.md).
- Workflow-run configuration (`pair run <workflow>`) is a YAML file per name in `.pair/adoption/tech/configurations/`: engine, model id and effort per step, selected by `--config` or the `workflows` key of `pair.config.json`, frozen in the run. A project file replaces the knowledge-base file of the same name. See [ADR-034](adr/adr-034-workflow-configuration-files.md).
- CLI workflows sharing a main checkout pause before host calls and step launches until the host quota resets. `engine.rateLimitWaitCapMinutes` in `pair.config.json` allows 70 minutes by default. Longer waits park unfinished cards, and zero parks immediately. Resume checks the remaining time. See the [host quota wait cap](../decision-log/2026-12-25-host-quota-wait-cap.md).
- Engine processes of `pair run` receive the driver's environment minus denied names when `.pair/adoption/tech/engine-environment.json` sets `enabled: true`. Without the file they inherit it unchanged. Gates, git and code host commands always keep the full environment. See [decision](../decision-log/2026-12-24-engine-environment-deny-list.md).
- A factory defines named lines in `.pair/adoption/tech/factories/<name>.yaml`. Each line references a workflow and can declare its own selection, limits and fleet. [ADR-049](adr/adr-049-factory-definitions.md) One [cron entry per repository](../decision-log/2026-12-30-factory-timer-cron.md) starts its scheduled lines.
- Development Collaboration owns coordination, engine selection and dispatch. Integration & Process Standardization supplies external adapters and installs workflow assets. The former JSON profiles are documented in [ADR-030](adr/adr-030-workflow-profile-layered-run-defaults.md).
- Fleet projects run state and telemetry into a read-only event protocol shared by the runner and hub. The CLI module owns the versioned schemas, pure validators and negotiation. Negotiated v2 snapshots include workflow progress. Fan-out children report their parent run in a separate v2 event. [ADR-045](adr/adr-045-fleet-protocol-v1.md)
- `pair-cli fleet server` is the single Fleet hub: `node:http` on loopback, with Postgres as its store. In local mode a TLS reverse proxy exposes only `POST /v1/events`, `POST /v1/enroll` `DELETE /v1/runners/self` and `GET /v1/requests`; operator reads and code creation stay local. [ADR-046](adr/adr-046-fleet-hub-node-http-postgres.md)
- Hosted mode adds GitHub OAuth and Postgres sessions for browser access behind a TLS proxy. Runner routes keep separate credentials. [ADR-053](adr/adr-053-fleet-hosted-access.md)
- The hub checks repository grants on each operator request. Administrators manage grants separately from reading runs. Postgres records each change in the same transaction. [ADR-054](adr/adr-054-fleet-repository-grants.md)
- The hub serves the static export of `apps/fleet-ui` alongside its read API. Turbo builds the export before the CLI for both npm and manual packages. [ADR-052](adr/adr-052-fleet-ui-static-export.md)
- Fleet step logs use an authenticated runner request route and the loopback read API. Runners resolve and redact Claude transcripts locally. Live delivery is opt-in per repository, and the hub cache follows the event retention policy. [ADR-050](adr/adr-050-fleet-transcript-delivery.md)
- A machine joins the hub with a one-time code (`fleet code`, `fleet connect`) and gets its own revocable credential in `~/.pair/fleet/`. `.pair/fleet/` in a repository holds settings only. [ADR-047](adr/adr-047-fleet-enrollment-one-time-code.md)
- `pair-cli fleet start` is the runner: one foreground process per machine that reports its presence and followed repositories to the hub. Runs never depend on it. [ADR-048](adr/adr-048-fleet-runner-foreground-process.md)

## Knowledge Base Distribution

- KB dataset is distributed separately from CLI bundle as GitHub release artifact.
- CLI auto-downloads KB on first run from GitHub releases (default) or custom URL.
- KB cache location: `~/.pair/kb/{version}/` for the official KB, `~/.pair/kb/external/{kind}-{hash}/` for every other source that needs materializing (only the remote-URL form keeps a `{label}`: `~/.pair/kb/external/url-{label}-{hash}/`; a `--source` directory is read in place and owns no slot; slot keyed by source identity — see the [2026-08-11 ADL](../decision-log/2026-08-11-kb-cache-slots-keyed-by-source-identity.md)).
- Fallback chain (default source only): monorepo dataset (checkout) → cache hit → default GitHub release. A source the user NAMES bypasses that chain and resolves to its own identity slot — `--source <path|url|git>`, or the program-level `--url` when the command names no `--source` (`--source` outranks it).
- Version coordination: CLI version maps to KB version (e.g. CLI v0.2.0 → KB v0.2.0).

### CLI Download Patterns

- **TTY Detection**: CLI UX adapts to environment using `process.stdout.isTTY` - progress bars in interactive terminals, simple logs in CI/CD. See [ADR-001](adr/adr-001-tty-detection-pattern.md).
- **Resume Support**: Interrupted downloads resume using HTTP Range requests with `.partial` file tracking. See [ADR-002](adr/adr-002-http-range-resume.md).
- **Integrity Validation**: All KB downloads validated using SHA256 checksums for security and corruption detection. See [ADR-003](adr/adr-003-checksum-validation.md).
- **Streaming Downloads**: Memory-efficient streaming writes with real-time progress tracking. See [ADR-004](adr/adr-004-streaming-downloads.md).

## Tooling Package Boundaries

- A package boundary tracks a bounded context, not a folder-level tool grouping. When two or more tool families map onto the same bounded context (e.g. `@pair/dev-tools`'s quality-gate tools and release-pipeline tooling both belong to Integration & Process Standardization — see [context](boundedcontext/integration-process-standardization.md)), they live in one package, organized into folders by tool family (e.g. `src/quality-gates/`, `src/release/`) — not split into a package per tool family. See [ADR-014](adr/adr-014-tool-package-boundary-by-bounded-context.md).

## Skills Distribution

- Skills are stored in `.skills/` within the KB dataset, following the Agent Skills open standard (agentskills.io).
- Each skill is a `SKILL.md` file in a category/name directory structure (e.g., `.skills/navigator/next/SKILL.md`).
- Skills are distributed to 6 AI tool directories via flatten/prefix naming transforms and multi-target distribution.
- Canonical target (`.claude/skills/`) receives physical copies; secondary targets receive symlinks.
- Windows environments fall back to copy mode (symlinks rejected at validation time). See [ADR-005](adr/adr-005-skills-infrastructure.md).
- A capability provider maps process slots to installed skills or adapters. The process owns the versioned slot contracts, scope and gates. See [ADR-042](adr/adr-042-capability-provider-contracts.md).

## Unattended Dispatch

- **Workflow dispatch uses the configured default.** `pair.config.json` sets `defaultWorkflow` to `delivery`; `pair run delivery --root N --parallel P` selects and runs cards in the root scope. The [workflow configuration guide](../../knowledge/guidelines/collaboration/automation/workflow-configuration.md#which-configuration-runs) gives the selection order. The [workflow grammar](../../knowledge/guidelines/collaboration/automation/workflow-grammar.md) defines the steps in the [delivery workflow](workflows/delivery.yaml).
- **The routing core is host-agnostic and credential-free.** It lives in the `pair-cli run` entry point (ADR-021 tier 2) as a pure function over the card, the labels a trigger observed, and the policy; the labels are an INPUT (`--card`/`--card-tags`) supplied by a thin per-host trigger adapter, never fetched by the driver. Adding a code host is a new adapter, never a change to the core.
- **Historical (retired by #701):** The former dispatch entry points below are superseded by `pair run delivery --root N --parallel P`.

- **A dispatched card reaches its workflow under that workflow's own argument name** (`--root` for `pair-loop`, `--story` for `pair-process-refine-story`/`pair-process-plan-tasks`), borrowed from its `## Arguments` table and never invented (D18). A mapping naming a workflow outside the KB catalog — or one the driver holds no such row for — **HALTs** with the uninstalled-workflow check, before eligibility and routing: an undeclared argument is ignored rather than rejected, and a workflow that picks its own subject when unscoped would then work a card nobody tagged while the trail below named the card that was. The mappable set is a declaration of its own (`DISPATCHABLE_WORKFLOWS`), asserted equal to the guideline's catalog table — knowing how a skill spells its scope is not what makes a tag allowed to route a card to it, and neither does it license routing to a workflow that needs a human: `pair-process-refine-story` is scopable, hand-drivable and deliberately NOT mappable, because its alignment gate ends only on an explicit human approval (ADR-024 item 8).
- **Nothing displaces the dispatched card as the run's scope.** `--root`, like `--skill`/`--prompt`, is refused alongside `--card` at parse time, and the handler reads the dispatched card before `config.scope.root`: an operator flag that silently outranked the mapping would drive the agent over one subtree while the audit trail, the on-issue record and the exclusive lock all named another (ADR-024 item 7).
- **The audit trail is split accordingly**: every decision is appended to the `## Audit Location` file, and the run-start record — only that one — is printed as a `DISPATCH-RECORD:` line for the host adapter to post on the card. Skips and endings stay in the file.
- **The cycle's host writes go through one PM/code-host adapter layer.** `scripts/host/` (shipped in every workflow skill) holds one adapter per tool — GitHub, Azure DevOps, Linear and Filesystem (PM side only) — behind the core and optional methods; card ids are opaque, validated by the bound adapter's `parseCardRef`. Board transitions and drift audits use shared decisions over adapter facts and require no host-specific branch in the core. The coordinator binds `pm-tool` / `code-host` once per run (ADR-018 resolution, `bind-hosts`), a declared host without an adapter HALTs `host-unsupported`, and a new host is a new file. See [ADR-026](adr/adr-026-pm-code-host-adapter-interface.md).
- **Autonomous prepare is an explicit exception to R3.11.** Refine-story phase 0 (the grill sync) stays a `gate; auto=halt` and lifts only when a caller passes BOTH `$approval: auto` AND `$prepare: never|when`; `$approval: auto` alone still halts. Self-answers are recorded in the card's `## Assumptions`; `prepare: always` (default) keeps R3.11. See [ADR-028](adr/adr-028-autonomous-prepare-r3-11-exception.md).
- **Never two runs on one card, within one working area**: a dispatch takes an exclusive per-card lock under `working_path` before spawning and releases it unconditionally (a crash writes `outcome=crashed` on the way out); a trigger burst is skipped and logged, never queued. The lock is filesystem-local, so a host that gives every job a fresh checkout needs its own concurrency group as the cross-job guard — see ADR-024's limitations.

---

All architectural implementations must follow these adopted standards. For process and rationale, see [way-of-working.md](../../way-of-working.md).
