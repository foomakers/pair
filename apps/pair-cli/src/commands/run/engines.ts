/**
 * The engine map — supported execution engines as DATA (US-451 T-2).
 *
 * One frozen record, keyed by engine id, is the whole of the CLI's engine knowledge:
 * executable, headless/stream flags, how a skill invocation and a prompt are handed over,
 * the autonomy and project-trust postures, and the terminal-event rules the stream reader
 * matches. Nothing else in the driver may branch on an engine id — the risk table in the
 * story records why (adding an engine must stay a DATA edit, so moving this map into the
 * KB later is a source swap, not a refactor).
 *
 * Every value here was read off the engine itself or off its harness guide
 * (`.pair/knowledge/guidelines/technical-standards/ai-development/agent-harness/`), never
 * guessed: `claude --help` / a live `claude -p … --output-format stream-json` run,
 * `opencode run --help` / a live `opencode run --format json` run, and pi's own
 * `dist/modes/print-mode.js` + `dist/core/agent-session.js` (`@earendil-works/pi-coding-agent@0.84.3`),
 * observed 2026-08-24. An engine whose terminal event could not be verified would have to
 * ship with NO rule at all, which is fail-closed by construction (AC7): with nothing to
 * match, every iteration reads as failed and the loop stops.
 */

/** Engine ids this CLI knows. Adding one is a data edit in `ENGINES` below. */
export const ENGINE_IDS = ['pi', 'opencode', 'claude', 'codex'] as const

export type EngineId = (typeof ENGINE_IDS)[number]

export function isEngineId(value: unknown): value is EngineId {
  return typeof value === 'string' && (ENGINE_IDS as readonly string[]).includes(value)
}

/**
 * How a recognised terminal event is spotted in the JSONL stream, as data.
 *
 * `match` is a set of dotted field paths that must ALL equal the given scalar for the line
 * to BE the terminal event; `successWhen`, when present, decides the outcome of a line that
 * already matched. A line matching neither is not terminal, and a stream carrying no
 * terminal line at all is a FAILED iteration (AC7) — the exit code is never consulted.
 */
export interface TerminalEventRule {
  readonly match: Readonly<Record<string, string | number | boolean>>
  readonly successWhen?: Readonly<Record<string, string | number | boolean>>
  /** Dotted path to a human-readable detail carried by the terminal event, when it has one. */
  readonly detailField?: string
  /** Dotted path to the agent's final text on the terminal event — where a stage's final JSON result lives. */
  readonly resultField?: string
}

/**
 * How the engine is told to run a pair skill.
 *
 * `slash` is the in-agent slash-command form (`/pair-loop --root 212`); `instruction` is the
 * portable natural-language form for engines that discover skills but expose no slash
 * syntax on a one-shot prompt. Both are prompt TEXT handed over as a single argv element —
 * never interpolated into a shell string (T-4).
 */
export type SkillInvocationStyle = 'slash' | 'instruction'

/**
 * Whether the driver can decide project trust for this engine, and how.
 *
 * - `headless-implicit`: the engine documents that its trust dialog is skipped in
 *   non-interactive mode, so there is no trust decision the driver could make or bypass.
 * - `none`: the engine has no project-trust concept.
 * - `provisioned`: trust lives in a store the engine (or `/pair-capability-setup-harness`)
 *   owns. The driver NEVER writes it — running against an unprovisioned project is an
 *   operator decision, taken with `--approve-project-trust` and printed (AC6).
 */
export type ProjectTrustPosture =
  | { readonly kind: 'headless-implicit'; readonly note: string }
  | { readonly kind: 'none'; readonly note: string }
  | { readonly kind: 'provisioned'; readonly store: string; readonly note: string }

/**
 * Whether confirmations can be kept ON for this engine.
 *
 * - `flag`: the engine confirms by default and `autonomyArgs` is the explicit opt-out.
 * - `always-on`: the engine has NO confirmation mechanism, so running it at all is an
 *   autonomy decision — the driver requires `--autonomous` explicitly rather than
 *   pretending confirmations are active (AC6, fail-loudly side).
 */
export type AutonomyPosture =
  | { readonly kind: 'flag'; readonly autonomyArgs: readonly string[] }
  | { readonly kind: 'always-on'; readonly note: string }

export interface EngineDefinition {
  readonly id: EngineId
  /** The executable, as it must be found on PATH. */
  readonly command: string
  /** Project-configured runner prefix before the engine's own flags. */
  readonly runnerArgs?: readonly string[]
  /** Args that put the engine in one-shot headless mode and make it emit JSONL. */
  readonly headlessArgs: readonly string[]
  /** Verified continuation command and its diagnostic for an unavailable session. */
  readonly resume?: {
    readonly headlessArgs?: readonly string[]
    readonly sessionArgs: (id: string) => readonly string[]
    readonly isMissing: (line: string, id: string) => boolean
    readonly isMissingEvent?: (payload: unknown, id: string) => boolean
  }
  /**
   * The flag this engine takes a model under, when a project pins one (`engine.model` in
   * pair.config.json), or a workflow profile gives a stage one (US-488). Run-wide `engine.model`
   * is the analogue of `--engine`; a profile's per-stage model overrides it for that stage.
   */
  readonly modelFlag?: string
  /**
   * The argv that sets a reasoning-effort level (US-488, US-560). Declared ONLY where verified against
   * the engine's real CLI (claude, codex); ABSENT elsewhere, so a profile's `effort` is never sent to
   * an engine without a verified flag — the run warns and the table marks it `ignored` instead.
   */
  readonly effortArgs?: (level: string) => readonly string[]
  /** Flag carrying the working directory, when the engine has one (`undefined` ⇒ spawn cwd). */
  readonly cwdFlag?: string
  readonly skillInvocationStyle: SkillInvocationStyle
  readonly autonomy: AutonomyPosture
  readonly projectTrust: ProjectTrustPosture
  readonly terminalEvents: readonly TerminalEventRule[]
  /**
   * US-603: engines whose terminal event carries no text (codex: `turn.completed` holds only `usage`)
   * expose the agent's final text on an EARLIER event: the LAST event matching `messageWhen` has its
   * `messageField` read as the stage's final text (and the marker line of a root selection).
   */
  readonly messageField?: string
  readonly messageWhen?: Readonly<Record<string, string | number | boolean>>
  /** US-623 AC3: argv making the engine write its final message to a file — a channel independent of the stream's last text. */
  readonly lastMessageArgs?: (path: string) => readonly string[]
  /** US-573 AC7: environment the engine's process needs on top of the driver's own (absent ⇒ none). */
  readonly env?: Readonly<Record<string, string>>
  /** #919: variables the engine documents it needs; a project's environment rule never removes them. */
  readonly requiredEnv: readonly string[]
  /** #929: how to tell, without a prompt, that the engine is signed in. Absent: the engine cannot say. */
  readonly login?: {
    readonly args: readonly string[]
    /** Output that means signed out; absent: a nonzero exit does. */
    readonly loggedOut?: RegExp
    readonly remedy: string
  }
  /** Where this entry's values were verified. Printed nowhere; read by the next maintainer. */
  readonly verifiedAgainst: string
  /**
   * The pair skill that installs or verifies this engine, when one covers it (US-503 AC4). An
   * engine-missing refusal names it, so the remedy is one command away; `undefined` ⇒ the
   * refusal is left exactly as it was.
   */
  readonly setup?: string
}

const BASE_ENV = ['PATH', 'HOME']

/**
 * pi — `pi --mode json "<prompt>"`.
 *
 * Terminal event: `agent_settled`, emitted once per settled agent run by
 * `AgentSession._emitAgentSettled` and forwarded verbatim to stdout by print mode's JSON
 * subscriber. pi documents no exit-code contract, which is the reason AC7 exists.
 *
 * pi has no permission prompts at all ("permission popups … intentionally absent", pi.md
 * §8) and no CLI trust flag: project trust is a per-directory decision in
 * `~/.pi/agent/trust.json` (pi.md §4).
 */
const PI: EngineDefinition = {
  id: 'pi',
  modelFlag: '--model',
  command: 'pi',
  headlessArgs: ['--mode', 'json'],
  resume: {
    sessionArgs: id => ['--session', id],
    isMissing: (line, id) => line === `No session found matching '${id}'`,
  },
  skillInvocationStyle: 'instruction',
  autonomy: {
    kind: 'always-on',
    note: 'pi has no permission prompts (agent-harness/pi.md §8), so it cannot run with confirmations active',
  },
  projectTrust: {
    kind: 'provisioned',
    store: '~/.pi/agent/trust.json',
    note: 'a headless pi run silently ignores project-local resources of an untrusted project (agent-harness/pi.md §4)',
  },
  terminalEvents: [{ match: { type: 'agent_settled' } }],
  verifiedAgainst:
    '@earendil-works/pi-coding-agent@0.84.3 (dist/modes/print-mode.js, dist/core/agent-session.js)',
  setup: '`/pair-capability-setup-harness` with `$harness: pi`',
  // pi 0.84.3 exits 0 when signed out (2026-12-30)
  login: { args: ['--list-models'], loggedOut: /No models available/, remedy: 'pi, then /login' },
  // pi-coding-agent@0.84.3 docs/providers.md, `--help`; pi-ai@0.84.3 dist/env-api-keys.js (2026-12-24)
  requiredEnv: [
    ...BASE_ENV,
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_OAUTH_TOKEN',
    'COPILOT_GITHUB_TOKEN',
    'ANT_LING_API_KEY',
    'AZURE_OPENAI_API_KEY',
    'OPENAI_API_KEY',
    'DEEPSEEK_API_KEY',
    'NVIDIA_API_KEY',
    'GEMINI_API_KEY',
    'AWS_BEARER_TOKEN_BEDROCK',
    'MISTRAL_API_KEY',
    'MOONSHOT_API_KEY',
    'GROQ_API_KEY',
    'CEREBRAS_API_KEY',
    'XAI_API_KEY',
    'OPENROUTER_API_KEY',
    'AI_GATEWAY_API_KEY',
    'ZAI_API_KEY',
    'ZAI_CODING_CN_API_KEY',
    'OPENCODE_API_KEY',
    'RADIUS_API_KEY',
    'HF_TOKEN',
    'FIREWORKS_API_KEY',
    'TOGETHER_API_KEY',
    'BASETEN_API_KEY',
    'KIMI_API_KEY',
    'MINIMAX_API_KEY',
    'MINIMAX_CN_API_KEY',
    'QWEN_TOKEN_PLAN_API_KEY',
    'QWEN_TOKEN_PLAN_CN_API_KEY',
    'XIAOMI_API_KEY',
    'XIAOMI_TOKEN_PLAN_CN_API_KEY',
    'XIAOMI_TOKEN_PLAN_AMS_API_KEY',
    'XIAOMI_TOKEN_PLAN_SGP_API_KEY',
  ],
}

/**
 * opencode — `opencode run --format json "<prompt>"`.
 *
 * Terminal event: a `step_finish` whose `part.reason` is `stop`. Intermediate steps carry
 * another reason (`tool-calls`), so they do not match and are not terminal — verified on a
 * live run, whose stream was `step_start` → `text` → `step_finish{part.reason:"stop"}`.
 */
const OPENCODE: EngineDefinition = {
  id: 'opencode',
  modelFlag: '--model',
  command: 'opencode',
  headlessArgs: ['run', '--format', 'json'],
  // `opencode run --session` can create a fresh session if the supplied ID is missing.
  cwdFlag: '--dir',
  skillInvocationStyle: 'instruction',
  autonomy: { kind: 'flag', autonomyArgs: ['--auto'] },
  projectTrust: {
    kind: 'none',
    note: 'opencode has no project-trust gate (agent-harness/opencode.md)',
  },
  terminalEvents: [{ match: { type: 'step_finish', 'part.reason': 'stop' } }],
  // opencode.ai/docs/providers, models.dev `env` (2026-12-24)
  requiredEnv: [
    ...BASE_ENV,
    'ANTHROPIC_API_KEY',
    'OPENAI_API_KEY',
    'GOOGLE_API_KEY',
    'GOOGLE_GENERATIVE_AI_API_KEY',
    'GEMINI_API_KEY',
    'OPENROUTER_API_KEY',
    'OPENCODE_API_KEY',
    'GROQ_API_KEY',
    'MISTRAL_API_KEY',
    'XAI_API_KEY',
    'DEEPSEEK_API_KEY',
    'CEREBRAS_API_KEY',
    'TOGETHER_API_KEY',
    'FIREWORKS_API_KEY',
    'HF_TOKEN',
    'NVIDIA_API_KEY',
    'AI_GATEWAY_API_KEY',
    'AZURE_API_KEY',
    'AWS_BEARER_TOKEN_BEDROCK',
    'MOONSHOT_API_KEY',
    'MINIMAX_API_KEY',
    'ZHIPU_API_KEY',
    'BASETEN_API_KEY',
    'XIAOMI_API_KEY',
    'COPILOT_GITHUB_TOKEN',
    'KONG_API_KEY',
    'BIFROST_API_KEY',
    'PORTKEY_API_KEY',
    'OLLAMA_API_KEY',
    'LITELLM_API_KEY',
    'LITELLM_PROXY_API_KEY',
  ],
  verifiedAgainst: 'opencode@1.18.15 (`opencode run --help`, live `opencode run --format json`)',
}

/**
 * Claude Code — `claude -p "<prompt>" --output-format stream-json --verbose`.
 *
 * One engine among others, deliberately: the control test in the story's Validation Strategy
 * only exists because the driver can be pointed at the executor this project already trusts.
 *
 * Terminal event: `{"type":"result", "subtype":"success"|…}` — verified on a live run.
 * `-p` also documents that "the workspace trust dialog is skipped in non-interactive mode",
 * so there is no trust decision here for the driver to take.
 */
const missingClaudeSession = (id: string) => `No conversation found with session ID: ${id}`

function claudeMissingSessionEvent(payload: unknown, id: string): boolean {
  if (typeof payload !== 'object' || payload === null) return false
  const event = payload as Record<string, unknown>
  return (
    event['type'] === 'result' &&
    event['subtype'] === 'error_during_execution' &&
    event['num_turns'] === 0 &&
    event['session_id'] === id &&
    Array.isArray(event['errors']) &&
    event['errors'].includes(missingClaudeSession(id))
  )
}

const CLAUDE: EngineDefinition = {
  id: 'claude',
  modelFlag: '--model',
  // `claude --help`: `--effort <level>` (low, medium, high, xhigh, max), verified 2026-10-19.
  effortArgs: level => ['--effort', level],
  command: 'claude',
  // US-654: a user-level `outputStyle` (e.g. one with keep-coding-instructions: false) replaces the
  // system prompt of headless stages and made `prepare` end without its JSON result.
  headlessArgs: [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--settings',
    '{"outputStyle":"default"}',
  ],
  resume: {
    sessionArgs: id => ['--resume', id],
    isMissing: (line, id) => line === missingClaudeSession(id),
    isMissingEvent: claudeMissingSessionEvent,
  },
  skillInvocationStyle: 'slash',
  // claude 2.1.358: exits 1 when signed out (2026-12-30)
  login: { args: ['auth', 'status'], remedy: 'claude auth login' },
  autonomy: { kind: 'flag', autonomyArgs: ['--permission-mode', 'bypassPermissions'] },
  projectTrust: {
    kind: 'headless-implicit',
    note: 'claude -p skips the workspace trust dialog (claude --help)',
  },
  terminalEvents: [
    {
      match: { type: 'result' },
      successWhen: { subtype: 'success' },
      detailField: 'subtype',
      resultField: 'result',
    },
  ],
  // US-573 AC7 (maintainer-observed, not re-measured here): without it `claude -p` stops a background
  // workflow after its 10-minute background-wait ceiling.
  env: { CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: '0' },
  // code.claude.com/docs/en/env-vars (2026-12-24)
  requiredEnv: [
    ...BASE_ENV,
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_AWS_API_KEY',
    'ANTHROPIC_FOUNDRY_API_KEY',
    'ANTHROPIC_FOUNDRY_AUTH_TOKEN',
    'AWS_BEARER_TOKEN_BEDROCK',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
    'CLAUDE_CODE_CLIENT_KEY',
  ],
  verifiedAgainst:
    'claude --help + live `claude -p --output-format stream-json` (2026-08-24); claude 2.1.325 `--help` lists `--settings <file-or-json>` (US-654; override of a user outputStyle, live-checked 2026-11-14: `--settings` outputStyle=default turns the init event output_style from Codex to default)',
}

/**
 * Codex as a tier-2 DRIVER, which ADR-021 already named one: "`claude -p` and Codex are legitimate
 * driver ENGINES, not competitors to tier 1". The engine map simply never carried the row.
 *
 * Distinct from #441, which asks a different question — whether Codex's own subagent primitive can
 * host the IN-SESSION coordinator (tier 1). Having subagents never excluded an engine from tier 2:
 * `claude` has them and is here. What qualifies an engine is being drivable headlessly, one process
 * per unit of work, over a stream carrying a terminal event.
 */
const CODEX: EngineDefinition = {
  id: 'codex',
  modelFlag: '--model',
  // `-c model_reasoning_effort=<level>` (codex config override), verified 2026-10-19. US-603: the level
  // is passed through unclamped (codex's model cache lists xhigh in `supported_reasoning_levels`).
  effortArgs: level => ['-c', `model_reasoning_effort=${level}`],
  command: 'codex',
  headlessArgs: ['exec', '--json'],
  resume: {
    headlessArgs: ['exec', 'resume', '--json'],
    sessionArgs: id => [id],
    isMissing: (line, id) =>
      line.includes(id) &&
      /No saved session found with ID|no rollout found for thread id/.test(line),
  },
  // codex-cli 0.180.0: exits 1 when signed out (2026-12-30)
  login: { args: ['login', 'status'], remedy: 'codex login' },
  skillInvocationStyle: 'instruction',
  autonomy: {
    kind: 'flag',
    autonomyArgs: ['--dangerously-bypass-approvals-and-sandbox'],
  },
  projectTrust: {
    kind: 'none',
    note: 'codex exec gates on its sandbox/approval policy, not on a per-project trust store',
  },
  // Two events, not one: the stream ends on `turn.completed` OR `turn.failed`, and they differ only
  // by type. The second rule's `successWhen` names the type that WOULD have been a success, so a
  // line that already matched `turn.failed` can never satisfy it — deliberately unsatisfiable, and
  // it reads as what it means: "terminal, and a success only when the turn completed".
  terminalEvents: [
    { match: { type: 'turn.completed' } },
    {
      match: { type: 'turn.failed' },
      successWhen: { type: 'turn.completed' },
      detailField: 'error.message',
    },
  ],
  // US-603: `turn.completed` carries only `usage`; the stage's final text is the last agent message.
  messageField: 'item.text',
  messageWhen: { type: 'item.completed', 'item.type': 'agent_message' },
  lastMessageArgs: path => ['--output-last-message', path],
  // learn.chatgpt.com/docs/config-file/environment-variables (2026-12-24)
  requiredEnv: [...BASE_ENV, 'CODEX_HOME', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'OPENAI_API_KEY'],
  verifiedAgainst:
    'codex-cli 0.166.0 — item.completed{item.type:agent_message,item.text} then turn.completed{usage}, ' +
    'recorded live in run/__fixtures__/codex-0.166-live.jsonl (read by codex-live-reader.test.ts). ' +
    'Earlier: 0.155.1 live run (2026-09-22): ' +
    'thread.started / turn.started / item.completed / turn.completed; turn.failed and its ' +
    "`error.message` read from the binary's own TurnFailedEvent symbols, not yet observed live",
}

export const ENGINES: Readonly<Record<EngineId, EngineDefinition>> = Object.freeze({
  pi: PI,
  opencode: OPENCODE,
  claude: CLAUDE,
  codex: CODEX,
})

/**
 * The engine used when neither a flag nor `pair.config.json` names one (AC12 — a repository
 * with no config file runs from this schema default).
 *
 * `claude` is the default because it is the engine this project's own delivery is validated
 * against (the control test), not because it is privileged: the whole point of the driver is
 * that the default is one line of data.
 */
export const DEFAULT_ENGINE_ID: EngineId = 'claude'
