#!/usr/bin/env node
import { removedRunFlags } from './commands/run/parser'
import { Command, Option } from 'commander'
import { join } from 'path'
import chalk from 'chalk'

import { commandRegistry } from './commands'
import { dispatchCommand, finalExitCode } from './commands/dispatcher'
import { requiresKbBootstrap } from './commands/bootstrap-policy'
import {
  fileSystemService,
  FileSystemService,
  setLogLevel,
  HttpClientService,
  NodeHttpClientService,
  logger,
} from '@pair/content-ops'
import { bootstrapEnvironment } from './config'
import { namedSource } from './config/cli'
import { validateCliOptions } from '#kb-manager'
import { runDiagnostics, isDiagEnabled, MIN_LOG_LEVEL } from './diagnostics'

// Helper type-guard to keep positional args typed as string[]
function onlyStrings(arr: unknown[]): string[] {
  return arr.filter((x): x is string => typeof x === 'string')
}

const pkg = JSON.parse(fileSystemService.readFileSync(join(__dirname, '..', 'package.json')))

/**
 * The name npm actually links into `node_modules/.bin` — the sole `bin` KEY of the manifest,
 * never `pkg.name`.
 *
 * Commander builds every `Usage:` line from `program.name()`, and that line is the FIRST
 * thing `--help` prints and the most copy-pasted string the CLI owns. Naming the program
 * `pkg.name` printed `Usage: @pair/pair-cli install [options]`, which answers
 * `command not found: @pair/pair-cli` when pasted (US-449) — the same defect the docs sweep
 * exists to remove, on the surface the story's AC1 names. `pkg.name` still feeds
 * `--version` and the description, where it is the right answer.
 *
 * Sole key by construction: a second published name would leave the help text a choice to
 * make. `commands/index.test.ts` reads the same key for the registry gate, so the two cannot
 * disagree about what "the binary" is.
 */
export function publishedBinName(manifest: { bin?: Record<string, string> }): string {
  const names = Object.keys(manifest.bin ?? {})
  const [bin] = names
  if (bin === undefined || names.length > 1) {
    throw new Error(
      `pair-cli package.json must declare exactly one \`bin\` key (found ${names.length})`,
    )
  }
  return bin
}

const PUBLISHED_BIN = publishedBinName(pkg)

const PAIR_BLUE = '#0062FF'
const PAIR_TEAL = '#00D1FF'

function pairLogo(): string {
  const blue = chalk.hex(PAIR_BLUE)('██')
  const teal = chalk.hex(PAIR_TEAL)('██')
  const name = chalk.bold.white('pair')
  return `${blue} ${teal}  ${name}`
}

setLogLevel(MIN_LOG_LEVEL)

export interface CliDependencies {
  fs: FileSystemService
  httpClient: HttpClientService
}

interface CommandDeps {
  fsService: FileSystemService
  httpClient: HttpClientService
  version: string
}

/**
 * Convert kebab-case string to camelCase
 */
function kebabToCamel(str: string): string {
  return str.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
}

/**
 * Normalize option keys from kebab-case to camelCase
 * Commander stores options with dashes (e.g., 'source-dir') but parsers expect camelCase (e.g., 'sourceDir')
 */
function normalizeOptionKeys(options: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(options)) {
    const camelKey = kebabToCamel(key)
    normalized[camelKey] = value
  }
  return normalized
}

export async function runCli(
  argv: string[],
  deps: CliDependencies = { fs: fileSystemService, httpClient: new NodeHttpClientService() },
): Promise<void> {
  const { fs: fsService, httpClient } = deps
  const program = new Command()

  program
    .name(PUBLISHED_BIN)
    .description(pkg.description)
    .version(pkg.version)
    .option(
      '--url <url|path>',
      'KB source used when a command names no --source (overrides default GitHub release)',
    )
    .option('-l, --log-level <level>', 'Set minimum log level (debug|info|warn|error)')
    .option('-v, --verbose', 'Enable verbose logging (deprecated; use --log-level debug)')
    // Live again since the pre-flight was revived (see `runKbPreflight`): `kb === false`
    // skips the pre-flight KB resolution for `install`/`update`. It cannot be combined with
    // `--url` — naming a source and refusing to fetch it is a contradiction, and
    // `validateCliOptions` rejects it.
    .option('--no-kb', 'Skip the knowledge base download (cannot be combined with --url)')
    // Prevent Commander from calling process.exit() automatically
    .exitOverride()
    .configureHelp({ sortSubcommands: true })

  program.addHelpText(
    'beforeAll',
    `\n  ${pairLogo()} ${chalk.dim(`v${pkg.version}`)}\n  ${chalk.hex(PAIR_BLUE)('Code is the easy part.')}\n`,
  )
  program.addHelpText(
    'afterAll',
    `\n  Run ${chalk.dim('pair-cli <command> --help')} for detailed usage of a specific command.\n`,
  )

  runDiagnostics(fsService)
  setupCommands(program, { fsService, httpClient, version: pkg.version })

  // Attach preAction hook
  attachPreActionHook(program, { fsService, httpClient, version: pkg.version })

  await program.parseAsync(argv)
}

export async function main() {
  // `pair-cli --help | head -1`: the reader closes the pipe early — quiet exit, like any Unix tool
  process.stdout.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'EPIPE') process.exit(0)
    throw e
  })
  try {
    await runCli(process.argv)
    // exitOverride() prevents Commander from calling process.exit() automatically.
    // Force exit so open handles (e.g. HTTP sockets from KB download) don't hang — but
    // forward the code the dispatcher reported: an explicit `process.exit(0)` OVERRIDES
    // `process.exitCode`, which is what made a failing install exit 0 (US-396 AC5).
    // Pipes are async: drain stdout first or large output is cut at 64 KiB.
    await new Promise<void>(resolve => process.stdout.write('', () => resolve()))
    process.exit(finalExitCode(process.exitCode))
  } catch (err: unknown) {
    // Handling Commander specific errors (like --help or invalid command)
    // that should not result in a red "failed" message if they are just info requests.
    const commanderErr = err as { code?: string }
    if (
      commanderErr.code === 'commander.helpDisplayed' ||
      commanderErr.code === 'commander.version'
    ) {
      return
    }

    // Handle the case where the "error" is just the version string being output
    // This happens when --version is passed but exitOverride() still throws
    const errMessage = err instanceof Error ? err.message : String(err)
    if (errMessage === pkg.version) {
      return
    }

    // Distinguish between environment errors and command execution errors if possible,
    // but centralize colors and exit logic here.
    logger.error(`Error: ${errMessage}`)

    // US-614: a usage refusal carries its own exit code (2).
    process.exit((err as { exitCode?: unknown }).exitCode === 2 ? 2 : 1)
  }
}

function addCommandOptions(
  cmd: Command,
  options: readonly { flags: string; description: string; defaultValue?: unknown }[],
): [Seen, Seen][] {
  if (cmd.name() === 'run') cmd.addOption(new Option('--run-snapshot <path>').hideHelp())
  for (const opt of options) {
    if (opt.flags.startsWith('[') || opt.flags.startsWith('<')) {
      cmd.argument(opt.flags, opt.description)
    } else if (cmd.name() === 'run' && removedRunFlags.has(opt.flags.split(' ')[0] ?? '')) {
      cmd.addOption(new Option(opt.flags, opt.description).hideHelp())
    } else {
      if ('defaultValue' in opt) {
        cmd.option(opt.flags, opt.description, opt.defaultValue as string | boolean | string[])
      } else {
        cmd.option(opt.flags, opt.description)
      }
    }
  }
  return trackContradictoryPairs(cmd, options)
}

type Seen = { flag: string; seen: boolean }

/**
 * Commander folds `--x` / `--no-x` into one key (the last wins), hiding the contradiction from the
 * parser. Both options emit their own event, so a command declaring the pair can refuse it.
 */
function trackContradictoryPairs(
  cmd: Command,
  options: readonly { flags: string }[],
): [Seen, Seen][] {
  const names = new Set(options.map(o => /^--[a-z][\w-]*/.exec(o.flags)?.[0]).filter(Boolean))
  const pairs: [Seen, Seen][] = []
  for (const name of names) {
    const negated = `--no-${name!.slice(2)}`
    if (!names.has(negated)) continue
    const pair: [Seen, Seen] = [
      { flag: name!, seen: false },
      { flag: negated, seen: false },
    ]
    cmd.on(`option:${name!.slice(2)}`, () => void (pair[0].seen = true))
    cmd.on(`option:${negated.slice(2)}`, () => void (pair[1].seen = true))
    pairs.push(pair)
  }
  return pairs
}

function refuseContradictions(pairs: [Seen, Seen][]): void {
  for (const [positive, negative] of pairs) {
    if (positive.seen && negative.seen) {
      throw new Error(
        `${positive.flag} and ${negative.flag} contradict each other: pass only one of them`,
      )
    }
  }
}

function buildCommandHelpText(examples: readonly string[], notes: readonly string[]): string {
  const exLines = examples.map((ex: string) => `  ${chalk.dim('$')} ${ex}`).join('\n')
  const noteLines = notes.map((note: string) => `  ${chalk.dim('•')} ${note}`).join('\n')
  return `
${chalk.bold('Examples:')}
${exLines}

${chalk.bold('Usage Notes:')}
${noteLines}
`
}

/**
 * The ARGUMENT half of a command's `usage`, i.e. what Commander's `.usage()` wants.
 *
 * The metadata writes the line whole (`pair-cli install [target] [options]`) so it reads as
 * what the user sees; Commander prints `Usage: <bin> <command> ` itself and appends only
 * this. Until US-449 nothing ever called `.usage()`, so the field rendered NOWHERE: eleven
 * `usage:` strings were renamed and gated while the one usage line a user actually reads
 * came from `program.name()` and named the package. Rendering it is what makes the registry
 * gate mean something.
 *
 * A string that does not carry the expected prefix yields `undefined` — Commander's own
 * generated usage, rather than a doubled `Usage: pair-cli install pair-cli install …`.
 * `commands/index.test.ts` asserts the prefix on every command, so that branch stays dead.
 */
export function usageArguments(usage: string, bin: string, command: string): string | undefined {
  const prefix = `${bin} ${command} `
  return usage.startsWith(prefix) ? usage.slice(prefix.length) : undefined
}

function registerCommandFromMetadata(
  prog: Command,
  commandName: keyof typeof commandRegistry,
  deps: CommandDeps,
): void {
  const { fsService, httpClient, version } = deps
  const cmdConfig = commandRegistry[commandName]
  const cmd = prog
    .command(cmdConfig.metadata.name)
    .description(cmdConfig.metadata.description)
    // CLI-WIDE RULE (deliberate, every command): Commander tolerates extra positionals
    // by default, which silently swallows an unquoted option value (`--name Acme KB` →
    // name "Acme") and hides each parser's positional-arity validation. Rejecting them
    // is a behavior change for any command that used to ignore a stray argument, so it
    // is documented once as a cross-command rule in reference/cli/commands.mdx
    // ("Rules that apply to every command") and reference/specs/cli-contracts.mdx
    // ("CLI-Wide Rules") — not as a scaffold-kb detail. Pinned by cli.test.ts
    // ("CLI-wide rule: excess positional arguments are rejected").
    .allowExcessArguments(false)

  const usage = usageArguments(cmdConfig.metadata.usage, PUBLISHED_BIN, cmdConfig.metadata.name)
  if (usage !== undefined) cmd.usage(usage)

  const contradictions = addCommandOptions(cmd, cmdConfig.metadata.options)
  cmd.addHelpText(
    'after',
    buildCommandHelpText(cmdConfig.metadata.examples, cmdConfig.metadata.notes),
  )

  cmd.action(async (...args: unknown[]) => {
    const cmdInstance = args[args.length - 1] as Command
    const cmdOptions = cmdInstance.opts<Record<string, unknown>>()
    refuseContradictions(contradictions)
    const globalOptions = prog.opts<Record<string, unknown>>()
    // Commander stores options with dashes in the name (e.g., 'source-dir' instead of 'sourceDir')
    // We need to convert kebab-case keys to camelCase for the parser
    const normalizedOptions = normalizeOptionKeys({ ...globalOptions, ...cmdOptions })
    const positionalArgs = onlyStrings(args.slice(0, -1))
    const config = cmdConfig.parse(normalizedOptions, positionalArgs)

    const initCwd = process.env['INIT_CWD']
    const configPath = normalizedOptions['config'] as string | undefined
    await dispatchCommand(config, fsService, {
      httpClient,
      cliVersion: version,
      ...(initCwd && { baseTarget: initCwd }),
      ...(configPath && { config: configPath }),
    })
  })
}

function setupCommands(prog: Command, deps: CommandDeps): void {
  Object.keys(commandRegistry).forEach(name => {
    registerCommandFromMetadata(prog, name as keyof typeof commandRegistry, deps)
  })

  prog.action((...actionArgs: unknown[]) => {
    const cmd = actionArgs[actionArgs.length - 1] as Command
    const unknownArgs = cmd.args
    if (unknownArgs.length > 0) {
      throw new Error(
        `Unknown command: ${unknownArgs[0]}\n\n  Run pair-cli --help to see available commands.`,
      )
    }
    console.log(`  ${chalk.dim('Run')} pair-cli --help ${chalk.dim('to see available commands.')}`)
    console.log(
      `  ${chalk.dim('Run')} pair-cli install --list-targets ${chalk.dim('to see asset registries.')}\n`,
    )
  })
}

/**
 * Apply the program-level `--log-level` (or its legacy `--verbose` alias).
 *
 * It runs BEFORE any pre-flight guard, deliberately: it is a program-level flag, so it must
 * take effect for every command — including the ones the pre-flight allow-list skips. It used to live
 * BELOW those guards, so `pair-cli <cmd> --log-level debug` silently did nothing and the only
 * level ever applied was the module-level default (US-395 review round 14). A command-level
 * `--log-level` (`package`, `update-link`) is applied later in that handler and still wins.
 */
function applyGlobalLogLevel(prog: Command): void {
  const globalOptions = prog.opts<{ logLevel?: string; verbose?: boolean }>()
  if (globalOptions.verbose && !globalOptions.logLevel) {
    // map legacy verbose flag to debug level
    globalOptions.logLevel = 'debug'
  }
  if (globalOptions.logLevel) {
    setLogLevel(globalOptions.logLevel)
  }
}

/**
 * The KB pre-flight: resolve (and if needed download) a knowledge base before a
 * KB-consuming command runs.
 *
 * It was dead code until now. Commander invokes a program-level hook as
 * `callback(hookedCommand, actionCommand)`, so `thisCommand` IS `prog` for EVERY
 * subcommand, and the old first guard — `if (thisCommand === prog) return` — always
 * returned. The consequences were user-visible: `--no-kb` still downloaded a KB (the flag
 * an air-gapped user reaches for), `validateCliOptions` never rejected `--url` together
 * with `--no-kb`, and the dataset accessibility probe never ran.
 *
 * Fixed in US-395 by testing the ACTION command instead, with the exemption list inverted
 * to an allow-list (see `bootstrap-policy`) so waking the hook up does not make every
 * read-only command reach for the network. `install` and `update` resolve a KB; nothing
 * else does.
 */
/**
 * Why the pre-flight must not run for this invocation, or `undefined` to proceed.
 *
 * Its own function because the answer depends on the ACTION command's options while the hook
 * reads the PROGRAM's: keeping the three cases named and together is what stops a fourth flag
 * from being added to `install` and silently inheriting a KB download it has no use for.
 *
 * It must be fed the MERGED option set — the same value the parsers see through
 * `namedSource` — not the action command's alone. `--url` is declared on the PROGRAM, so
 * `actionCommand.opts()` never carries it (commander@11: for both `pair-cli install --url X` and
 * `pair-cli --url X install`, `url` lands on the program's opts and the subcommand's are `{}`), and
 * with the command's set alone this predicate could not see a named remote source: the
 * pre-flight warmed `external/url-…` and the command re-fetched the same archive into the same
 * slot — 2 full downloads per remote `install|update --url` in a released layout. Same
 * predicate as the resolver and the parsers is not enough; it has to be the same INPUT too.
 */
function preflightSkipReason(cmd: {
  source?: string
  url?: string
  offline?: boolean
  listTargets?: boolean
}): string | undefined {
  // Reads local config and nothing else; a KB is of no use to it.
  if (cmd.listTargets === true) return 'list-targets'
  // The air-gapped path (`install --offline --source /local/kb`). A fetch here does not degrade
  // the run, it FAILS it — and `validateCommandOptions` has not run yet, so an `--offline` with
  // no source would otherwise download an entire KB before reporting the invocation invalid.
  if (cmd.offline === true) return 'offline'
  // A command that names its own source resolves it itself; warming the official slot downloads
  // a KB the run never opens. Same predicate the resolver and the parsers use, so the three
  // layers cannot disagree on what "named" means.
  const named = namedSource({
    ...(cmd.source !== undefined && { source: cmd.source }),
    ...(cmd.url !== undefined && { url: cmd.url }),
  })
  return named !== undefined ? 'named-source' : undefined
}

/**
 * The one option set the pre-flight decides on: the ACTION command's flags with the program's
 * merged over them, `--source`/`--url` precedence applied exactly as `namedSource` applies it.
 *
 * Both sets are needed and neither alone is enough. `thisCommand` is the PROGRAM for a
 * program-level `preAction` hook, so it carries only the program's flags (`--url`, `--no-kb`);
 * every flag that names the command's own source — `--source`, `--offline`, `--list-targets` —
 * is declared on the SUBCOMMAND and is invisible there. Reading only the program's set made the
 * revived pre-flight fetch the official KB for `install --source … --offline` (round 19);
 * reading only the command's made it fetch a remote `--url` the command then fetched again
 * (round 21). Merging here is what leaves ONE value for every reader below.
 */
function preflightOptions(
  prog: Command,
  actionCommand: Command,
): { source?: string; url?: string; offline?: boolean; listTargets?: boolean; kb: boolean } {
  const progOptions = prog.opts<{ url?: string; kb: boolean }>()
  const cmdOptions = actionCommand.opts<{
    source?: string
    url?: string
    offline?: boolean
    listTargets?: boolean
  }>()
  const url = cmdOptions.url ?? progOptions.url
  return { ...cmdOptions, ...(url !== undefined && { url }), kb: progOptions.kb }
}

async function runKbPreflight(args: {
  prog: Command
  thisCommand: Command
  actionCommand: Command
  ctx: { fsService: FileSystemService; httpClient: HttpClientService; version: string }
}): Promise<void> {
  const { prog, thisCommand, actionCommand, ctx } = args

  // Commander invokes a program-level `preAction` hook as `callback(hookedCommand,
  // actionCommand)` — the FIRST argument is the command the hook was attached to, i.e. the
  // program itself, for every subcommand. So the old guard here, `if (thisCommand === prog)
  // return`, was always true and this entire pre-flight was dead code: `--no-kb` still
  // downloaded a KB, `--log-level` was inert everywhere except two command-level flags, and
  // `bootstrapEnvironment` never ran at all.
  //
  // The right test is on the ACTION command: skip only when no subcommand matched.
  if (actionCommand === prog) return

  // Only KB-consuming commands resolve a KB (allow-list — see bootstrap-policy).
  if (!requiresKbBootstrap(actionCommand.name())) return

  const options = preflightOptions(thisCommand, actionCommand)

  // ABOVE the skip, deliberately, and the ONLY place this rule is enforced now. `--url` +
  // `--no-kb` is incoherent whatever the pre-flight decides next, and its rejection used to fire
  // only as a SIDE EFFECT of the pre-flight running on into `bootstrapEnvironment` — so making
  // `--url` a skip reason (as it must be: a named source is fetched by the command) would
  // silently delete an error `--help`, the CLI reference, the contracts spec and the ADL all
  // document.
  validateCliOptions({ ...(options.url && { url: options.url }), kb: options.kb })

  const skip = preflightSkipReason(options)
  if (skip !== undefined) {
    if (isDiagEnabled()) console.error(`[pair:diag] Skipping KB pre-flight (${skip})`)
    return
  }

  // No source to pass on: reaching here means none was named, so the only KB to warm is the
  // official one (see `bootstrapEnvironment`).
  await bootstrapEnvironment({
    fsService: ctx.fsService,
    httpClient: ctx.httpClient,
    version: ctx.version,
    kb: options.kb,
  })
}

function attachPreActionHook(
  prog: Command,
  ctx: { fsService: FileSystemService; httpClient: HttpClientService; version: string },
): void {
  prog.hook('preAction', async (thisCommand, actionCommand) => {
    // Suppress banner when --json is active (machine-readable output)
    const subOpts = actionCommand.opts<{ json?: boolean; worktreeInventory?: boolean }>()
    const quietFactory =
      actionCommand.name() === 'factory' &&
      ['tick', '_scheduled'].includes(actionCommand.args[0] ?? '')
    if (!subOpts.json && !subOpts.worktreeInventory && !quietFactory) {
      console.log(`\n  ${pairLogo()} ${chalk.dim(`v${ctx.version}`)}`)
      console.log(`  ${chalk.hex(PAIR_BLUE)('Code is the easy part.')}\n`)
    }

    applyGlobalLogLevel(prog)

    await runKbPreflight({ prog, thisCommand, actionCommand, ctx })
  })
}

if (require.main === module) {
  main()
}
