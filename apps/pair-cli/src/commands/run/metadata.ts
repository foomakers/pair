export const runCommandMetadata = {
  name: 'run',
  description: 'Run a YAML workflow on a chosen engine',
  usage: 'pair-cli run [workflow] [options]',
  examples: [
    'pair-cli run --worktree-inventory                    # inspect local worktrees without any writes',
    'pair-cli run refinement --card 217                    # refine, classify and plan tasks for a Draft card',
    'pair-cli run quick --card 627 --dry-run                # validate and print the steps without launching them',
    'pair-cli run quick --card 627 --dry-run --mock-outputs scenario.json  # simulate which steps run, are skipped or unknown',
    'pair-cli run delivery --root 66 --parallel 3           # run up to 3 independent cards at once',
    'pair-cli run delivery --card 521 --more-rounds 1       # grant one more round to a parked loop',
  ],
  options: [
    {
      flags: '--worktree-inventory',
      description:
        'Read-only worktree inventory: owned paths, retention reasons, estimated allocated bytes and missing registrations. Does not run a workflow.',
    },
    {
      flags: '[workflow]',
      description:
        'Workflow name or file path; select cards with --card, --root, --filter or --assignee. Without a name, defaultWorkflow selects the workflow.',
    },
    { flags: '--engine <id>', description: 'Engine to run: pi | opencode | claude | codex' },
    {
      flags: '--restart',
      description:
        'US-652: with a workflow name, archive the run directory and start the run over (a complete run is otherwise left as it is)',
    },
    {
      flags: '--no-resume',
      description:
        '#830: with a workflow name and no --card, leave unfinished runs alone and select new cards only (default: they resume first, Review, In Progress, Ready, Draft)',
    },
    {
      flags: '--more-rounds <n>',
      description:
        'Grant n rounds to a parked loop. An active batch resumes it after its checkpoint poll (PAIR_CHECKPOINT_POLL_SECONDS, default 30)',
    },
    {
      flags: '--approve <card>',
      description: 'Approve a parked workflow for this card as the authenticated platform user',
    },
    {
      flags: '--reject <reason>',
      description: 'Reject the parked workflow on --card with a reason',
    },
    {
      flags: '--config <name|file>',
      description:
        'US-672: with a workflow name, the configuration (engine, model, effort per step): a name under `.pair/adoption/tech/configurations/` (else the knowledge-base default) or the path of a file. Without it: `pair.config.json` `workflows.<workflow>.configuration`, then `workflows.default.configuration`, then the engine default',
    },
    {
      flags: '--config-override <json>',
      description:
        'US-672: with a workflow name, a JSON object deep-merged over the configuration, validated like a file and recorded in the run',
    },
    {
      flags: '--param <name=value...>',
      description:
        'With a workflow name, a value for a declared workflow param, coerced to its declared type; repeatable. Wins over --params-file and the default; an unknown name or a value of the wrong type is refused before launch',
    },
    {
      flags: '--params-file <path>',
      description:
        'With a workflow name, a JSON or YAML map of workflow param values; overridden by --param, overrides defaults',
    },
    {
      flags: '--mock-outputs <path>',
      description:
        'With a workflow name and --dry-run, a JSON map of step ids to mocked results (a loop step: an array, one element per round); prints which steps would run, be skipped or stay unknown, launching nothing',
    },
    {
      flags: '--reconfigure',
      description:
        "US-672: with a workflow name and --config and/or --config-override, replace the run's frozen configuration; steps already ok are not run again",
    },
    {
      flags: '--skill <name>',
      description: 'Legacy option. Run the skill in your assistant or use a workflow step.',
    },
    { flags: '--prompt <text>', description: 'Legacy option. Put the prompt in a workflow step.' },
    {
      flags: '--root <id>',
      description: 'Select the direct children of this root for a workflow',
    },
    {
      flags: '--filter <tag>',
      description: 'Select cards by label',
    },
    {
      flags: '--assignee <login|@me>',
      description: 'Select cards assigned to this user',
    },
    {
      flags: '--status <macrostates>',
      description: 'Select cards by canonical state',
    },
    {
      flags: '--preset <full|escalate-red|supervised|custom>',
      description: 'Select an autonomy preset for a card delivery cycle',
    },
    {
      flags: '--until <ready|pr|merged>',
      description: 'Set how far the card delivery cycle proceeds',
    },
    {
      flags: '--prepare <gate>',
      description:
        'Set the card preparation gate: hold-always, hold-never or hold-when with optional label conditions',
    },
    {
      flags: '--merge <gate>',
      description:
        'Set the card merge gate: hold-always, hold-never or hold-when with optional label conditions',
    },
    {
      flags: '--card <id>',
      description:
        'Select or resume one card, or select a comma-separated list. Without a workflow name, uses defaultWorkflow or the first matching workflow in pair.config.json.',
    },
    {
      flags: '--telemetry',
      description:
        'Record local telemetry. Workflow runs retain one JSONL ledger per instance under the working area’s telemetry directory. Overrides the configured telemetry setting.',
    },
    {
      flags: '--no-telemetry',
      description: 'Disable local telemetry for this run unless --token-budget requires it',
    },
    {
      flags: '--card-tags <list>',
      description:
        "Comma-separated labels the trigger observed on --card — an explicit override. Absent with --autonomous ⇒ the card's live labels are read from the tracker (unreadable ⇒ fails closed, nothing runs); empty (an unlabelled card) or unmapped ⇒ the readiness fallback decides (US-487 AC14): the board state through `## State Mapping`; Draft/Ready-without-breakdown routes to the matching prep skill (skipped under --autonomous), Ready starts the delivery-cycle coordinator",
    },
    {
      flags: '--pr <n>',
      description:
        'US-487: enters the delivery-cycle coordinator at its review stage ({verify, first, r0}), never prepare (requires --card)',
    },
    {
      flags: '--rounds <n|max>',
      description:
        "US-487: bounds the delivery cycle's remediation rounds — never widened past the policy's maxFixRounds (requires --card)",
    },
    {
      flags: '--run-id <id>',
      description:
        'Override the workflow run ID used to locate saved state. Single-card runs default to <workflow>-<card>.',
    },
    {
      flags: '--parallel <n>',
      description: 'Maximum concurrent cards in a workflow run',
    },
    { flags: '--cwd <dir>', description: 'Working directory for the run' },
    {
      flags: '--autonomous',
      description: 'YAML workflow agent steps already run with unattended engine permissions.',
    },
    {
      flags: '--approve-project-trust',
      description:
        'Explicit operator authorization to run where the engine does not trust the project',
    },
    {
      flags: '--approve-ineligible',
      description:
        'Explicit operator authorization for THIS --autonomous run on a card `## Eligibility` would exclude (announced, never persisted)',
    },
    {
      flags: '--eligibility-filter <labels>',
      description: 'Override the eligibility filter for this card run',
    },
    {
      flags: '--iteration-timeout <seconds>',
      description: 'Maximum wall-clock duration for one engine invocation',
    },
    {
      flags: '--stop-at <timestamp>',
      description: 'Stop launching work at this ISO timestamp with a time zone',
    },
    {
      flags: '--max-duration <duration>',
      description: 'Limit the whole run to a duration such as 45m or 2h',
    },
    {
      flags: '--token-budget <tokens>',
      description: 'Limit total read, cached and written tokens for the run. Enables telemetry.',
    },
    {
      flags: '--stop-grace <duration>',
      description: 'Interrupt running steps this long after a limit is reached, e.g. 30s',
    },
    {
      flags: '--idle-timeout <seconds>',
      description: 'Stop an engine invocation after this duration without an event',
    },
    {
      flags: '--quiet',
      description: 'Print plain progress without live card lines',
    },
    {
      flags: '--verbose',
      description:
        "Live terminal: also print the driver's technical lines (stage records, dispatch records, banner)",
    },
    {
      flags: '--json',
      description: 'Emit the run events as NDJSON on stdout (human text goes to stderr)',
    },
    {
      flags: '--no-color',
      description: 'No ANSI colors in live progress (NO_COLOR is honoured too)',
    },
    {
      flags: '--profile <name>',
      description: 'Select stage engine, model, effort and context for a card or skill run',
    },
    {
      flags: '--workflow-config <path>',
      description: 'Select an external workflow profile for a card or skill run',
    },
    {
      flags: '--dry-run',
      description: 'Resolve engine, skill, perimeter and policy, print them, spawn nothing',
    },
  ],
  notes: [
    'A named workflow selects and runs cards according to its configuration',
    '--dry-run previews the workflow or selection without launching steps',
    'An unscoped workflow previews its cards and requires terminal confirmation',
    'Project-trust approval is independent of engine permission prompts',
    'engine.bin and engine.model in pair.config.json configure the executable and model',
  ],
} as const
