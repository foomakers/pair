import { parseParamArgs, type FactorySelection } from '@pair/workflows'
import { MAX_TIMEOUT_SECONDS } from '../../config/engine-block'
import { ENGINE_IDS, isEngineId, type EngineId } from './engines'
import { idSafetyFailure, isSafeId, isSafePromptText, promptSafetyFailure } from './prompt-safety'

/**
 * The perimeter's scope components, expressed with `pair-next`'s OWN frozen parameter names
 * (ADR-017 §1). The driver adds no scoping concept of its own (AC8).
 */
export interface RunScopeOptions {
  parallel?: number
  root?: string
  /** One label, or a comma-separated any-of list (US-521); validated as a list by the shared script. */
  filter?: string
  /** US-521: `@me` or a login — `pair-next --assignee`. */
  assignee?: string
  /** US-521: comma-separated canonical macrostates — `pair-next --status`. */
  status?: string
}

/**
 * US-521: the autonomy arguments of the delivery cycle (`run --card`), RAW — the grammar, the precedence and
 * the decision belong to `autonomy-policy.mjs`, which this CLI only spawns (pair-cli owns no cycle rule).
 */
export interface RunAutonomyArguments {
  /** US-576: `full | escalate-red | supervised | custom` — validated by the shared script. */
  preset?: string
  until?: string
  prepare?: string
  merge?: string
}

/**
 * What the engine is asked to run: a skill (named, or resolved by the cascade in T-4) or a
 * verbatim prompt. Discriminated, never an optional bag — a run is one or the other.
 */
export type RunInvocationRequest =
  | { kind: 'skill'; name?: string }
  | { kind: 'prompt'; text: string }

/**
 * What a trigger observed, and the whole of what the dispatcher (US-217) is told about the card.
 *
 * Two facts, both DATA: which card fired, and the labels it carried at that moment. The driver never
 * reads them from a tracker — it holds no host credentials — so the trigger's own thin adapter is
 * what supplies them, and that is what keeps the routing core host-agnostic.
 */
export interface RunDispatchRequest {
  readonly card: string
  /** Empty when the trigger observed no labels: an untagged card routes to nothing, by design. */
  readonly tags: readonly string[]
  /** US-487: entry `--pr` — present only when passed; the cycle enters at `{verify, first, r0}`. */
  readonly pr?: number
  /**
   * US-487: the cycle coordinator's own run identity, `story-<card>` unless `--run-id` overrides it.
   *
   * Defined as a NON-ENUMERABLE own property (see `withRunId` below) so it never appears in a
   * `toEqual` comparison against US-217's original `{ card, tags }` shape — every pre-existing
   * dispatch assertion stays byte-identical — while `dispatch.runId` (property access) still reads
   * it, exactly as `handler.ts` and every new US-487 test do.
   */
  readonly runId: string
  /** D1: false when `--card-tags` was ABSENT (non-enumerable): the live labels are then read. */
  readonly tagsObserved?: boolean
  /** US-487: `--rounds` — a positive integer bound, or the literal `'max'` (never widened). */
  readonly rounds?: number | 'max'
}

/** US-652: `pair run <workflow> --card <id>` — a workflow file run step by step, its own path beside the cycle. */
export type WorkflowFlagAnswer = {
  readonly verdict: 'approved' | 'rejected'
  readonly note?: string
}

export interface RunWorkflowRequest {
  /** A workflow name, or the path of a workflow file. */
  readonly name: string
  readonly card: string
  /** Parallelism for any fan-out produced by this run. */
  readonly parallel?: number
  /** `--run-id`, when passed; the host defaults it to `<workflow>-<card>`. */
  readonly runId?: string
  /** `--restart`: archive the run directory and start over. */
  readonly restart: boolean
  /** `--no-resume`: leave unfinished runs alone and select new cards only. */
  readonly noResume?: boolean
  /** `--config <name|file>`: the configuration (engine, model, effort per step) of the run. */
  readonly config?: string
  /** `--config-override '<json>'`: deep-merged over the configuration. */
  readonly configOverride?: string
  /** `--reconfigure`: replace the run's frozen configuration. */
  readonly reconfigure?: true
  /** `--param name=value`: values for the workflow's `params`; they win over `--params-file`. */
  readonly params?: Readonly<Record<string, string>>
  /** `--params-file <path>`: a JSON or YAML map of param values. */
  readonly paramsFile?: string
  /** `--mock-outputs <path>`: with `--dry-run`, a JSON map of step ids to mocked results to simulate. */
  readonly mockOutputs?: string
  readonly moreRounds?: number
  readonly flagAnswer?: WorkflowFlagAnswer
}

export interface RunWorkflowBatch extends Omit<RunWorkflowRequest, 'card'> {
  readonly factory?: {
    readonly file: string
    readonly line: string
    readonly scheduled?: {
      readonly at: number
      readonly report: (
        outcome:
          | { readonly kind: 'started' }
          | { readonly kind: 'skipped'; readonly reason: 'not due' | 'already running' | 'locked' },
      ) => void
    }
    readonly selection: FactorySelection
    readonly parallelSource?: 'flag' | 'line'
    readonly overrides: Readonly<
      Pick<ParseRunOptions, 'parallel' | 'maxDuration' | 'tokenBudget' | 'stopGrace' | 'stopAt'>
    >
  }
  readonly cards?: readonly string[]
  readonly root?: string
  readonly filter?: string
  readonly status?: string
  readonly assignee?: string
  readonly parallel?: number
}

export interface RunCommandConfig {
  command: 'run'
  /** US-652: present only when a workflow name was passed as the positional argument. */
  workflow?: RunWorkflowRequest
  workflowBatch?: RunWorkflowBatch
  /** Internal immutable configuration passed from the root/parallel parent. */
  runSnapshot?: string
  /** AC-24: explicit --telemetry / --no-telemetry; absent reads the adoption. */
  telemetry?: boolean
  limits?: {
    readonly stopAtMs?: number
    readonly maxDurationMs?: number
    readonly tokenBudget?: number
    readonly stopGraceMs?: number
    readonly flags: string
  }
  /** Present only when `--engine` was passed; resolution precedence lives in T-2. */
  engine?: EngineId
  invocation: RunInvocationRequest
  scope: RunScopeOptions
  /** US-521: `--until` / `--prepare` / `--merge` — present only when passed. */
  autonomy?: RunAutonomyArguments
  /** Present only when `--cwd` was passed; otherwise the process working directory. */
  cwd?: string
  /** Explicit opt-in — never inferable from configuration (AC6). */
  autonomous: boolean
  /** Explicit operator authorization to run in a project the engine does not trust (AC6). */
  approveProjectTrust: boolean
  /** `--approve-ineligible`: this ONE run may proceed on a card `## Eligibility` would exclude. */
  approveIneligible: boolean
  /** Internal (the loop sets it): the effective filter as THIS card's eligibility; needs `--card`. */
  eligibilityFilter?: string
  /** US-573: `--iteration-timeout` — an opt-in TOTAL cap per iteration; absent ⇒ none (the idle timeout guards hangs). */
  iterationTimeoutSeconds?: number
  /** US-573: `--idle-timeout` — present only when passed; precedence over the policy/config lives in `resolveIdleTimeout`. */
  idleTimeoutSeconds?: number
  /** US-573: `--quiet` (today's plain output) or `--json` (NDJSON run events); absent ⇒ live progress. */
  output?: 'quiet' | 'json'
  /** Live terminal: also print the driver's technical lines (hidden by default). */
  verbose?: boolean
  /** US-573: `--no-color` (NO_COLOR is honoured too, by the renderer). */
  noColor?: true
  /** Present only when `--card` was passed: the run is a tag-driven dispatch (US-217). */
  dispatch?: RunDispatchRequest
  /** US-488: `--profile <name>` — present only when passed. */
  profile?: string
  /** US-488: `--workflow-config <path>` — present only when passed. */
  workflowConfig?: string
  /** Inspect the repository's existing worktrees without executing a workflow. */
  worktreeInventory?: true
  /** Resolve, print and exit without spawning anything. */
  dryRun: boolean
}

interface ParseRunOptions {
  worktreeInventory?: boolean
  runSnapshot?: string
  telemetry?: boolean
  engine?: string
  skill?: string
  prompt?: string
  root?: string
  filter?: string
  assignee?: string
  status?: string
  preset?: string
  until?: string
  prepare?: string
  merge?: string
  cwd?: string
  autonomous?: boolean
  approveProjectTrust?: boolean
  approveIneligible?: boolean
  eligibilityFilter?: string
  iterationTimeout?: string | number
  idleTimeout?: string | number
  stopAt?: string | undefined
  maxDuration?: string | undefined
  tokenBudget?: string | number | undefined
  stopGrace?: string | undefined
  quiet?: boolean
  json?: boolean
  verbose?: boolean
  /** commander's `--no-color` ⇒ `color: false`. */
  color?: boolean
  card?: string
  cardTags?: string
  dryRun?: boolean
  /** US-487: `--pr` — meaningful only with `--card` (the cycle coordinator's own entry). */
  pr?: string | number
  /** US-487: `--run-id` — meaningful only with `--card`; defaults to `story-<card>`. */
  runId?: string
  /** US-487: `--rounds` — meaningful only with `--card`. */
  rounds?: string
  /** US-491: `--parallel N` — the fan-out; with `--root` and/or `--filter` (US-522). */
  parallel?: string | number | undefined
  /** US-488: `--profile <name>` — the workflow profile (per-stage engine/model/effort/context); needs `--card`, `--root` or `--parallel`. */
  profile?: string
  /** US-488: `--workflow-config <path>` — an external profile file, wins over every other source; needs `--card`, `--root` or `--parallel`. */
  workflowConfig?: string
  /** US-652: `--restart` — only with a workflow name. */
  restart?: boolean
  /** #830: `--no-resume` (commander sets `resume: false`). */
  resume?: boolean
  /** US-672: `--config`, `--config-override`, `--reconfigure` — only with a workflow name. */
  config?: string | undefined
  configOverride?: string
  reconfigure?: boolean
  /** `--param`, `--params-file` — only with a workflow name. */
  param?: string | string[]
  paramsFile?: string
  /** `--mock-outputs` — only with a workflow name and `--dry-run`. */
  mockOutputs?: string
  moreRounds?: string | number
  approve?: string
  reject?: string
}

function parsePositiveInteger(flag: string, raw: string | number): number {
  const value = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${flag} must be a positive integer (received: ${String(raw)})`)
  }
  return value
}

/** A timeout flag: a positive integer of seconds `setTimeout` can hold. */
function parseTimeoutSeconds(flag: string, raw: string | number): number {
  const value = parsePositiveInteger(flag, raw)
  if (value > MAX_TIMEOUT_SECONDS) {
    throw new Error(
      `${flag} must be at most ${MAX_TIMEOUT_SECONDS} seconds (received: ${String(raw)})`,
    )
  }
  return value
}

function parseStopAt(raw: string): number {
  const timestamp = Date.parse(raw)
  const iso =
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/
  const date = raw.slice(0, 10)
  // Date.parse normalizes impossible calendar dates such as February 30.
  if (
    !iso.test(raw) ||
    !Number.isFinite(timestamp) ||
    !new Date(date).toISOString().startsWith(date)
  )
    throw new Error('--stop-at must be an ISO timestamp with a time zone')
  return timestamp
}

function parseDurationMs(flag: '--max-duration' | '--stop-grace', raw: string): number {
  const unit = { s: 1000, m: 60_000, h: 3_600_000 }[raw.slice(-1)]
  if (!unit || !/^\d+[smh]$/.test(raw))
    throw new Error(`${flag} needs a duration in seconds, minutes or hours, e.g. 30s, 45m or 2h`)
  const value = Number(raw.slice(0, -1)) * unit
  if ((value === 0 && flag === '--max-duration') || value > MAX_TIMEOUT_SECONDS * 1000)
    throw new Error(`${flag} duration out of range`)
  return value
}

function parseTokenBudget(raw: string | number): number {
  const value = Number(raw)
  if (!/^\d+$/.test(String(raw)) || !Number.isSafeInteger(value) || value <= 0)
    throw new Error('--token-budget must be a positive safe integer')
  return value
}

function limitsOf(options: ParseRunOptions): Pick<RunCommandConfig, 'limits'> {
  const { stopAt, maxDuration, tokenBudget, stopGrace } = options
  const flags = [
    stopAt !== undefined && `--stop-at ${stopAt}`,
    maxDuration !== undefined && `--max-duration ${maxDuration}`,
    tokenBudget !== undefined && `--token-budget ${tokenBudget}`,
    stopGrace !== undefined && `--stop-grace ${stopGrace}`,
  ].filter(Boolean)
  if (!flags.length) return {}
  return {
    limits: {
      flags: flags.join(' '),
      ...(stopAt !== undefined && { stopAtMs: parseStopAt(stopAt) }),
      ...(maxDuration !== undefined && {
        maxDurationMs: parseDurationMs('--max-duration', maxDuration),
      }),
      ...(tokenBudget !== undefined && { tokenBudget: parseTokenBudget(tokenBudget) }),
      ...(stopGrace !== undefined && { stopGraceMs: parseDurationMs('--stop-grace', stopGrace) }),
    },
  }
}

function optionalText(value: string | undefined, flag: string): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new Error(`${flag} was passed with an empty value`)
  return trimmed
}

/**
 * An identifier the driver splices into a prompt (`--root`).
 *
 * Content-checked at PARSE time (round 6, Major): `--root` and `--filter` reach `buildPromptText`
 * exactly as the policy-read values do, and were the only two of the five arriving unchecked. Tier 1
 * HALTs on `args.root` failing `isSafeId` for the same reason, and its own `whenToUse` calls these
 * "untrusted adoption/argument data" — the expected caller here is CI/cron, where the value is
 * routinely interpolated from somewhere else.
 */
function identifierText(value: string | undefined, flag: string): string | undefined {
  const trimmed = optionalText(value, flag)
  if (trimmed === undefined) return undefined
  if (!isSafeId(trimmed)) throw new Error(idSafetyFailure(flag, trimmed))
  return trimmed
}

/** Free text the driver splices into a prompt (`--filter`): characters bounded, shape untouched. */
function promptSafeText(value: string | undefined, flag: string): string | undefined {
  const trimmed = optionalText(value, flag)
  if (trimmed === undefined) return undefined
  if (!isSafePromptText(trimmed)) throw new Error(promptSafetyFailure(flag, trimmed))
  return trimmed
}

/** `--skill` and `--prompt` are one choice, not two independent flags. */
function resolveInvocation(options: ParseRunOptions): RunInvocationRequest {
  // The SIXTH prompt-bound value (round 7, Major): a skill name is an identifier the driver
  // splices into the invocation line, and it is also used as a PATH SEGMENT by the probe — so it
  // gets `--root`'s rule, which rejects both the injection payload and the traversal.
  const skill = identifierText(options.skill, '--skill')
  const { prompt } = options
  if (skill !== undefined && prompt !== undefined) {
    throw new Error('--skill and --prompt are mutually exclusive: pass one, not both')
  }
  if (prompt === undefined) return { kind: 'skill', ...(skill && { name: skill }) }
  if (prompt.trim().length === 0) throw new Error('--prompt was passed with an empty value')
  return { kind: 'prompt', text: prompt }
}

function resolveEngineFlag(engine: string | undefined): EngineId | undefined {
  if (engine === undefined) return undefined
  if (!isEngineId(engine)) {
    throw new Error(`Unknown engine '${engine}'. Supported engines: ${ENGINE_IDS.join(', ')}`)
  }
  return engine
}

/**
 * `--card` + `--card-tags` — the dispatch request, or nothing (US-217).
 *
 * `--card-tags` is comma-separated because a trigger renders a label LIST into one argument; a tag
 * may carry spaces (`good first issue`), so the split is on commas alone and each entry is only
 * trimmed. A label carrying a comma is out of support here for the same reason `## Eligibility`
 * HALTs on one: the schema's separator wins, and the fix is to rename or re-project the label.
 *
 * `--skill`, `--prompt` and `--root` alongside `--card` are REFUSED rather than silently ranked: a
 * dispatched card is the WHOLE answer to what the run is about — the mapping says which workflow,
 * and the card itself is the scope that workflow receives (ADR-024 item 7). A second answer to
 * either half is the ambiguity the mapping exists to remove.
 *
 * `--root` is the more dangerous of the three and was the one missing: `--card 217 --root 300`
 * used to parse, and the run then drove the agent over subtree 300 while the audit trail, the
 * on-issue `DISPATCH-RECORD:` comment and the exclusive per-card lock all named 217 — card 300
 * unguarded (its own lock still free, so a second trigger on it starts a second agent on the same
 * branch) and card 217 credited with work nothing did on it. `--filter` is deliberately NOT
 * refused: it narrows which cards a selector picks up *within* the run, it does not name a subject.
 */
const FLAGS_CONFLICTING_WITH_CARD = [
  ['skill', '--skill'],
  ['prompt', '--prompt'],
  ['root', '--root'],
] as const

/**
 * `runId` is attached as a NON-ENUMERABLE own property, deliberately.
 *
 * `RunDispatchRequest.runId` always defaults to `story-<card>` — even when `--run-id` was never
 * passed (US-487) — but US-217's own pre-existing tests assert the dispatch object `toEqual`s the
 * bare `{ card, tags }` shape for a call that passes neither flag. `toEqual` ignores `undefined`
 * properties, never ABSENT-vs-DEFINED ones, so an enumerable `runId: 'story-217'` would fail every
 * one of those byte-identical assertions. A non-enumerable property is invisible to `toEqual`'s
 * (and `Object.keys`'s) enumeration, while `dispatch.runId` — plain property access, exactly how
 * `handler.ts` and every new US-487 test read it — still returns it.
 */
function withRunId<T extends object>(dispatch: T, runId: string): T & { readonly runId: string } {
  return Object.defineProperty(dispatch, 'runId', {
    value: runId,
    enumerable: false,
    configurable: true,
    writable: false,
  }) as T & { readonly runId: string }
}

/** `--rounds` — a positive integer bound, or the literal `max` (never widened past policy). */
function resolveRounds(raw: string | undefined): number | 'max' | undefined {
  if (raw === undefined) return undefined
  if (raw === 'max') return 'max'
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`--rounds must be a positive integer or the literal "max" (received: ${raw})`)
  }
  return value
}

/**
 * `--card-tags`/`--pr`/`--run-id`/`--rounds` are meaningful only once a card is dispatched (T-1,
 * edge case): the card is the unit, and there is nothing for any of them to act on without one.
 */
function assertNoDispatchFlagsWithoutCard(options: ParseRunOptions): void {
  if (options.cardTags !== undefined) {
    throw new Error('--card-tags was passed without --card: there is no card to dispatch')
  }
  if (options.pr !== undefined) {
    throw new Error('--pr was passed without --card: the card is the unit (US-487 edge case)')
  }
  if (options.runId !== undefined) {
    throw new Error('--run-id was passed without --card: there is nothing to run a cycle on')
  }
  if (options.rounds !== undefined) {
    throw new Error('--rounds was passed without --card: the card is the unit (US-487)')
  }
}

function resolveDispatch(options: ParseRunOptions): RunDispatchRequest | undefined {
  const card = identifierText(options.card, '--card')
  if (card === undefined) {
    assertNoDispatchFlagsWithoutCard(options)
    return undefined
  }
  // EVERY conflicting flag is named, not just the first one found: an operator who fixes the flag
  // the message named and re-runs into a second refusal learns the rule one flag per attempt.
  const conflicting = FLAGS_CONFLICTING_WITH_CARD.filter(([key]) => options[key] !== undefined).map(
    ([, flag]) => flag,
  )
  if (conflicting.length > 0) {
    throw new Error(
      `--card cannot be combined with ${conflicting.join(' or ')}: a dispatched card is the whole ` +
        'subject of the run. The `## Workflows` mapping in .pair/adoption/tech/automation.md ' +
        'decides which workflow runs, and the card itself is the scope it runs on, passed under ' +
        "that workflow's own name for it. Drop --card to invoke a skill on a scope you choose.",
    )
  }

  const pr = options.pr === undefined ? undefined : parsePositiveInteger('--pr', options.pr)
  const runId =
    options.runId === undefined ? `story-${card}` : identifierText(options.runId, '--run-id')!
  const rounds = resolveRounds(options.rounds)

  const dispatch = {
    card,
    tags: resolveCardTags(options.cardTags),
    ...(pr !== undefined && { pr }),
    ...(rounds !== undefined && { rounds }),
  }
  // Absent flag ≠ empty flag: an EMPTY `--card-tags` is the observation "no labels"; an ABSENT one is
  // "nobody told us" (the live labels are read). Non-enumerable for the same toEqual reason as runId.
  Object.defineProperty(dispatch, 'tagsObserved', {
    value: options.cardTags !== undefined,
    enumerable: false,
  })
  return withRunId(dispatch, runId)
}

/**
 * Each observed label, checked by content: they are reported, audited and matched, never executed.
 *
 * An **empty value is not a malformed flag** — it is the observation "this card carries no labels",
 * which is precisely the state AC2 is about and the one every host adapter produces for an
 * unlabelled card (`join(github.event.issue.labels.*.name, ',')` renders `""`). Refusing it would
 * put the opt-in boundary out of reach of the entry point: the commonest card on a board would fail
 * its trigger job instead of being skipped cleanly. It is therefore the one flag on this command
 * where empty is data rather than an error — a HOLE inside a list still is one (below), because
 * there the caller rendered a list and lost an item.
 */
function resolveCardTags(raw: string | undefined): readonly string[] {
  if (raw === undefined || raw.trim().length === 0) return []
  const trimmed = raw.trim()
  const tags = parseCardTags(trimmed)
  validateTags(tags, raw.trim())
  return tags
}

function parseCardTags(trimmed: string): string[] {
  const looksLikeJson = trimmed.startsWith('[') || trimmed.startsWith('{')
  if (looksLikeJson) {
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      throw new Error('--card-tags contains invalid JSON')
    }
    if (Array.isArray(parsed) && parsed.every(t => typeof t === 'string')) {
      return parsed
    }
    throw new Error('--card-tags JSON must be a string array')
  }
  return trimmed.split(',').map(tag => tag.trim())
}

function validateTags(tags: string[], rawTrimmed: string): void {
  for (const tag of tags) {
    if (tag.length === 0) {
      throw new Error(`--card-tags contains an empty tag: ${rawTrimmed}`)
    }
    if (!isSafePromptText(tag)) throw new Error(promptSafetyFailure('--card-tags', tag))
  }
}

/** `--profile` / `--workflow-config` select a workflow profile in every run mode. */
function resolveProfileSelection(options: ParseRunOptions): {
  profile?: string
  workflowConfig?: string
  runSnapshot?: string
} {
  const profile = optionalText(options.profile, '--profile')
  const workflowConfig = optionalText(options.workflowConfig, '--workflow-config')
  const runSnapshot = optionalText(options.runSnapshot, '--run-snapshot')
  return {
    ...(profile && { profile }),
    ...(workflowConfig && { workflowConfig }),
    ...(runSnapshot && { runSnapshot }),
  }
}

function resolveScope(options: ParseRunOptions): RunScopeOptions {
  const root = identifierText(options.root, '--root')
  const filter = promptSafeText(options.filter, '--filter')
  const assignee = promptSafeText(options.assignee, '--assignee')
  const status = promptSafeText(options.status, '--status')
  return {
    ...(options.parallel !== undefined && {
      parallel: parsePositiveInteger('--parallel', options.parallel),
    }),
    ...(root && { root }),
    ...(filter && { filter }),
    ...(assignee && { assignee }),
    ...(status && { status }),
  }
}

/**
 * US-521: `--until`, `--prepare`, `--merge` drive ONE card's delivery cycle, so they need `--card` — or
 * `--parallel` (with or without `--watch`), whose fan-out forwards them to every child `run --card` it spawns.
 * Anywhere else they are refused here, never silently ignored.
 * Content is only safety-checked (prompt/shell); the grammar is the shared script's.
 */
function refuseAutonomyOffCycle(preset?: string, until?: string, prepare?: string): never {
  const flag =
    preset !== undefined
      ? '--preset'
      : until !== undefined
        ? '--until'
        : prepare !== undefined
          ? '--prepare'
          : '--merge'
  throw new Error(
    `${flag} sets how far ONE card's delivery cycle goes and is only meaningful with --card or --parallel ` +
      '(the loop forwards it to every child card; a plain skill run takes no autonomy arguments)',
  )
}

function resolveAutonomyArguments(options: ParseRunOptions): RunAutonomyArguments | undefined {
  const preset = promptSafeText(options.preset, '--preset')
  const until = promptSafeText(options.until, '--until')
  const prepare = promptSafeText(options.prepare, '--prepare')
  const merge = promptSafeText(options.merge, '--merge')
  if ([preset, until, prepare, merge].every(v => v === undefined)) return undefined
  if (options.card === undefined && options.parallel === undefined)
    refuseAutonomyOffCycle(preset, until, prepare)
  return {
    ...(preset && { preset }),
    ...(until && { until }),
    ...(prepare && { prepare }),
    ...(merge && { merge }),
  }
}

/** The loop's per-card eligibility input (`--eligibility-filter`): meaningless without `--card`. */
function eligibilityFilterOf(options: ParseRunOptions): { eligibilityFilter?: string } {
  const value = promptSafeText(options.eligibilityFilter, '--eligibility-filter')
  if (value === undefined) return {}
  if (options.card === undefined) {
    throw new Error(
      "--eligibility-filter is the loop's per-card eligibility input and needs --card",
    )
  }
  return { eligibilityFilter: value }
}

/** US-573 AC3: one output mode — `--quiet` and `--json` contradict each other and are refused together. */
function outputModeOf(
  options: ParseRunOptions,
): Pick<RunCommandConfig, 'output' | 'noColor' | 'verbose'> {
  if (options.quiet === true && options.json === true)
    throw new Error('--quiet and --json are two output modes; pass at most one')
  return {
    ...(options.quiet === true && { output: 'quiet' as const }),
    ...(options.json === true && { output: 'json' as const }),
    ...(options.color === false && { noColor: true as const }),
    ...(options.verbose === true && { verbose: true as const }),
  }
}

/**
 * Parses `pair-cli run` options into a typed config. PURE — no filesystem, no PATH probe, no
 * spawn: every resolution (engine, skill, policy) happens later, in modules that take their
 * probes injected.
 *
 * Two defaults are load-bearing and asserted by tests: `autonomous` and
 * `approveProjectTrust` are FALSE with no flags, so the parser can never pre-empt AC6.
 */
/** Flags of the cycle and of the loop: none of them reaches a workflow run. */
const FLAGS_NOT_FOR_A_WORKFLOW = [
  ['skill', '--skill'],
  ['prompt', '--prompt'],
  ['cardTags', '--card-tags'],
  ['pr', '--pr'],
  ['rounds', '--rounds'],
  ['preset', '--preset'],
  ['until', '--until'],
  ['prepare', '--prepare'],
  ['merge', '--merge'],
  ['eligibilityFilter', '--eligibility-filter'],
] as const

const passed = <K extends keyof ParseRunOptions>(
  options: ParseRunOptions,
  flags: ReadonlyArray<readonly [K, string]>,
): string[] => flags.filter(([key]) => options[key] !== undefined).map(([, flag]) => flag)

/** `--config`, `--config-override` and `--reconfigure` configure a workflow run; the cycle has its own flags. */
function refuseStrayConfiguration(options: ParseRunOptions): void {
  const stray = passed(options, [
    ['config', '--config'],
    ['configOverride', '--config-override'],
    ['reconfigure', '--reconfigure'],
    ['param', '--param'],
    ['paramsFile', '--params-file'],
    ['mockOutputs', '--mock-outputs'],
  ])
  if (stray.length > 0)
    throw new Error(
      `${stray.join(' and ')} need a workflow name: they configure \`pair-cli run <workflow> --card <id>\`; ` +
        'the delivery cycle takes --profile and --workflow-config',
    )
}

/** `--param` and `--params-file` of a workflow run. */
function paramsOf(options: ParseRunOptions): Pick<RunWorkflowRequest, 'params' | 'paramsFile'> {
  const paramsFile = optionalText(options.paramsFile, '--params-file')
  const args = options.param === undefined ? [] : [options.param].flat()
  return {
    ...(args.length > 0 && { params: parseParamArgs(args) }),
    ...(paramsFile !== undefined && { paramsFile }),
  }
}

/** `--mock-outputs` simulates a preview: it needs `--dry-run`. */
function mockOf(options: ParseRunOptions): Pick<RunWorkflowRequest, 'mockOutputs'> {
  const mockOutputs = optionalText(options.mockOutputs, '--mock-outputs')
  if (mockOutputs !== undefined && options.dryRun !== true)
    throw new Error('--mock-outputs simulates a preview: add --dry-run')
  return mockOutputs === undefined ? {} : { mockOutputs }
}

/** The configuration flags of a workflow run, checked together. */
function configurationOf(
  options: ParseRunOptions,
): Pick<RunWorkflowRequest, 'config' | 'configOverride' | 'reconfigure'> {
  const config = optionalText(options.config, '--config')
  const configOverride = optionalText(options.configOverride, '--config-override')
  if (options.reconfigure === true && config === undefined && configOverride === undefined)
    throw new Error(
      "--reconfigure needs --config and/or --config-override: it replaces the run's configuration with it",
    )
  return {
    ...(config !== undefined && { config }),
    ...(configOverride !== undefined && { configOverride }),
    ...(options.reconfigure === true && { reconfigure: true as const }),
  }
}

/**
 * US-652: the positional argument names a workflow. `--profile` and `--workflow-config` are refused
 * with it — a workflow run has one engine and its default model for every step until #672.
 */
function workflowFlagAnswer(
  options: ParseRunOptions,
  card: string,
): WorkflowFlagAnswer | undefined {
  if (options.approve === undefined && options.reject === undefined) return undefined
  if (options.restart === true || options.dryRun === true)
    throw new Error('An approval flag requires a parked workflow; omit --restart and --dry-run')
  if (options.approve !== undefined) {
    if (options.reject !== undefined) throw new Error('Use only one of --approve and --reject')
    if (identifierText(options.approve, '--approve') !== card)
      throw new Error('--approve names another card; it must match --card')
    return { verdict: 'approved' }
  }
  return { verdict: 'rejected', note: promptSafeText(options.reject, '--reject')! }
}

function refuseStrayWorkflowFlags(options: ParseRunOptions): undefined {
  if (options.restart === true)
    throw new Error(
      '--restart was passed without a workflow name: it restarts `pair-cli run <workflow> --card <id>`',
    )
  refuseStrayConfiguration(options)
  if (options.moreRounds !== undefined) throw new Error('--more-rounds needs a workflow name')
  if (options.approve !== undefined || options.reject !== undefined)
    throw new Error('Approval flags need a workflow name')
  return undefined
}

function resolveWorkflowRun(
  name: string | undefined,
  options: ParseRunOptions,
): Pick<RunCommandConfig, 'workflow' | 'workflowBatch'> {
  if (name === undefined) {
    refuseStrayWorkflowFlags(options)
    return {}
  }
  const workflow = promptSafeText(name, 'the workflow name')!
  assertWorkflowFlags(workflow, options)
  const { cards, ...scope } = parseWorkflowScope(options)
  const request = workflowRequest(workflow, options)
  if (cards?.length === 1 && Object.keys(scope).every(key => key === 'parallel')) {
    const card = cards[0]!
    const flagAnswer = workflowFlagAnswer(options, card)
    return {
      workflow: {
        ...request,
        card,
        ...(options.parallel !== undefined && {
          parallel: parsePositiveInteger('--parallel', options.parallel),
        }),
        ...(flagAnswer !== undefined && { flagAnswer }),
      },
    }
  }
  if (
    passed(options, [
      ['approve', '--approve'],
      ['reject', '--reject'],
    ]).length > 0
  )
    throw new Error('Approval flags require a single-card workflow run')
  return {
    workflowBatch: {
      ...request,
      ...scope,
      ...(cards !== undefined && { cards }),
      ...(options.parallel !== undefined && {
        parallel: parsePositiveInteger('--parallel', options.parallel),
      }),
    },
  }
}

function assertWorkflowFlags(workflow: string, options: ParseRunOptions): void {
  const configured = passed(options, [
    ['profile', '--profile'],
    ['workflowConfig', '--workflow-config'],
  ])
  if (configured.length > 0)
    throw new Error(
      `${configured.join(' and ')} cannot be combined with a workflow name: \`pair-cli run ${workflow}\` ` +
        'is configured with --config and --config-override; --profile and --workflow-config belong to the delivery cycle',
    )
  const foreign = passed(options, FLAGS_NOT_FOR_A_WORKFLOW)
  if (foreign.length > 0)
    throw new Error(
      `${foreign.join(', ')} cannot be combined with a workflow name: \`pair-cli run ${workflow}\` takes ` +
        '--card, --engine, --config, --config-override, --reconfigure, --param, --params-file, --mock-outputs, --run-id, --restart, --dry-run, --cwd, the run limits, timeouts and output flags.',
    )
}

function workflowCards(value: ParseRunOptions['card']): string[] | undefined {
  if (value === undefined) return undefined
  return [
    ...new Set(
      String(value)
        .split(',')
        .map(raw => {
          const card = identifierText(raw.trim(), '--card')
          if (card === undefined) throw new Error('--card contains an empty identifier')
          return card
        }),
    ),
  ]
}

function parseWorkflowScope(options: ParseRunOptions) {
  const scope = resolveScope(options)
  const cards = workflowCards(options.card)
  if (cards !== undefined && scope.root !== undefined)
    throw new Error('--card cannot be combined with --root')
  return { cards, ...scope }
}

function workflowRequest(workflow: string, options: ParseRunOptions) {
  const runId = identifierText(options.runId, '--run-id')
  const moreRounds =
    options.moreRounds === undefined
      ? undefined
      : parsePositiveInteger('--more-rounds', options.moreRounds)
  return {
    name: workflow,
    ...(runId !== undefined && { runId }),
    restart: options.restart === true,
    ...(options.resume === false && { noResume: true }),
    ...configurationOf(options),
    ...paramsOf(options),
    ...mockOf(options),
    ...(moreRounds !== undefined && { moreRounds }),
  }
}

function withoutWorkflowScope(input: ParseRunOptions): ParseRunOptions {
  const common = { ...input }
  for (const key of ['card', 'root', 'filter', 'assignee', 'status', 'parallel'] as const)
    delete common[key]
  return common
}

/** The one positional argument `run` takes: a workflow name (US-652). */
function workflowOf(
  args: string[],
  input: ParseRunOptions,
): Pick<RunCommandConfig, 'workflow' | 'workflowBatch'> {
  if (args.length > 1) {
    throw new Error(
      `Command 'run' accepts one positional argument, the workflow name: ${args.join(', ')}`,
    )
  }
  return resolveWorkflowRun(args[0], input)
}

const removedRunOptions = {
  profile: ['--profile', 'Use --config to select a workflow configuration.'],
  workflowConfig: ['--workflow-config', 'Use --config with the workflow configuration file.'],
  preset: ['--preset', 'Select the workflow that declares the desired steps.'],
  until: ['--until', 'Select the workflow that stops at the desired step.'],
  prepare: ['--prepare', 'Use the full workflow or declare refinement and planning steps.'],
  merge: ['--merge', 'Declare approval and merge steps in the workflow.'],
  rounds: ['--rounds', 'Set loop.max in the workflow or use --more-rounds on a parked loop.'],
  pr: ['--pr', 'Use the documented review-fix workflow example for an existing PR.'],
  cardTags: ['--card-tags', 'The workflow reads live card labels.'],
  eligibilityFilter: ['--eligibility-filter', 'Use --filter or declare selection in the workflow.'],
  approveIneligible: ['--approve-ineligible', 'Use --filter or change the workflow selection.'],
  runSnapshot: ['--run-snapshot', 'Resume the saved workflow with --run-id.'],
} as const satisfies Partial<Record<keyof ParseRunOptions, readonly [string, string]>>

export const removedRunFlags = new Set(
  Object.values(removedRunOptions).map(([flag]) => flag as string),
)

function rejectRemovedOptions(input: ParseRunOptions): void {
  for (const key of Object.keys(removedRunOptions) as (keyof typeof removedRunOptions)[]) {
    if (input[key] === undefined) continue
    const [flag, replacement] = removedRunOptions[key]
    throw new Error(`${flag} was removed. ${replacement}`)
  }
}

function workflowOptions(
  input: ParseRunOptions,
  workflow: ReturnType<typeof workflowOf>,
): ParseRunOptions {
  if (workflow.workflowBatch !== undefined) return withoutWorkflowScope(input)
  if (workflow.workflow !== undefined && input.parallel !== undefined) {
    const rest = { ...input }
    delete rest.parallel
    return rest
  }
  return input
}

function inventoryConfig(input: ParseRunOptions, args: string[]): RunCommandConfig {
  const allowed = new Set([
    'worktreeInventory',
    'cwd',
    'json',
    'quiet',
    'verbose',
    'color',
    'resume',
    'dryRun',
    'kb', // Global Commander default for --no-kb (run never bootstraps).
    'logLevel',
  ])
  if (
    args.length ||
    Object.entries(input).some(
      ([key, value]) => !allowed.has(key) && value !== undefined && value !== false,
    )
  )
    throw new Error(
      '--worktree-inventory is read-only and cannot be combined with a workflow or run controls',
    )
  const cwd = optionalText(input.cwd, '--cwd')
  return {
    command: 'run',
    worktreeInventory: true,
    invocation: { kind: 'skill' },
    scope: {},
    ...(cwd && { cwd }),
    autonomous: false,
    approveProjectTrust: false,
    approveIneligible: false,
    ...outputModeOf(input),
    dryRun: true,
  }
}

export function parseRunCommand(input: ParseRunOptions, args: string[] = []): RunCommandConfig {
  rejectRemovedOptions(input)
  if (input.worktreeInventory) return inventoryConfig(input, args)
  const workflow = workflowOf(args, input)
  const options = workflowOptions(input, workflow)

  const engine = resolveEngineFlag(options.engine)
  const cwd = optionalText(options.cwd, '--cwd')
  const dispatch = resolveDispatch(options)
  const profileSelection = resolveProfileSelection(options)
  const autonomy = resolveAutonomyArguments(options)

  return {
    command: 'run',
    ...workflow,
    ...limitsOf(options),
    ...telemetryOptionOf(options),
    ...(engine && { engine }),
    ...(dispatch && { dispatch }),
    ...profileSelection,
    invocation: resolveInvocation(options),
    scope: resolveScope(options),
    ...(autonomy && { autonomy }),
    ...(cwd && { cwd }),
    autonomous: options.autonomous === true,
    approveProjectTrust: options.approveProjectTrust === true,
    approveIneligible: options.approveIneligible === true,
    ...eligibilityFilterOf(options),
    ...(options.iterationTimeout !== undefined && {
      iterationTimeoutSeconds: parseTimeoutSeconds('--iteration-timeout', options.iterationTimeout),
    }),
    ...(options.idleTimeout !== undefined && {
      idleTimeoutSeconds: parseTimeoutSeconds('--idle-timeout', options.idleTimeout),
    }),
    ...outputModeOf(options),
    dryRun: options.dryRun === true,
  }
}

function telemetryOptionOf(options: ParseRunOptions): Pick<RunCommandConfig, 'telemetry'> {
  if (options.tokenBudget !== undefined) return { telemetry: true }
  return options.telemetry === undefined ? {} : { telemetry: options.telemetry }
}
