/**
 * `pnpm release <pre|rc|final> [--version X.Y.Z] [--dry-run]` — prints the plan,
 * then dispatches version.yml. `--json` prints the plan only (CI guard / cleanup);
 * `--cleanup-for X.Y.Z[-ch.N]` prints the tags that publishing it obsoletes.
 * `--no-fetch` plans from HEAD; `--help` prints usage. Unknown arguments are rejected.
 */
import { execFileSync } from 'child_process'
import { fileSystemService as fs } from '@pair/content-ops'
import { join } from 'path'
import { parseArgs } from 'util'
import { REPO_ROOT } from '../quality-gates/repo-root'
import {
  type Bump,
  type Channel,
  parseChangesetBump,
  planRelease,
  predecessors,
} from './release-state'

const CHANNELS: Channel[] = ['pre', 'rc', 'final']
const USAGE =
  'Usage: release <pre|rc|final> [--version X.Y.Z] [--dry-run] [--json] [--no-fetch] [--help]\n' +
  '       release --cleanup-for X.Y.Z[-ch.N]'
const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { encoding: 'utf8' }).trim()

/** Local v* tags that exist on origin: deleted-on-origin tags are ignored, local-only ones left alone. */
function originTags(): string[] {
  const local = () => sh('git', ['tag', '-l', 'v*']).split('\n').filter(Boolean)
  if (!sh('git', ['remote']).split('\n').includes('origin')) return local() // no origin (local repo)
  sh('git', ['fetch', '--tags', '--force', 'origin'])
  const remote = new Set(
    sh('git', ['ls-remote', '--tags', '--refs', 'origin', 'v*'])
      .split('\n')
      .map(l => l.split('refs/tags/')[1]),
  )
  return local().filter(t => remote.has(t))
}

export function readTags(): Record<string, string> {
  const tags: Record<string, string> = {}
  for (const t of originTags()) tags[t] = sh('git', ['rev-list', '-n1', t])
  return tags
}

export function readTagParents(): Record<string, string> {
  const parents: Record<string, string> = {}
  for (const t of originTags()) {
    const parent = sh('git', ['rev-list', '-n1', '--parents', t]).split(' ')[1]
    if (parent) parents[t] = parent
  }
  return parents
}

export function readBumps(dir = join(REPO_ROOT, '.changeset')): Bump[] {
  return fs
    .readdirSync(dir)
    .map(d => d.name)
    .filter(f => f.endsWith('.md') && f !== 'README.md')
    .map(f => parseChangesetBump(fs.readFileSync(join(dir, f))))
    .filter((b): b is Bump => b !== null)
}

function dispatch(channel: string, version: string | undefined): void {
  const a = ['workflow', 'run', 'version.yml', '-f', `channel=${channel}`]
  if (version) a.push('-f', `version=${version}`)
  sh('gh', a)
  console.log('Dispatched version.yml')
}

/** Strict parse: throws on unknown option, missing/empty value or extra argument. */
function parse(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv.filter(a => a !== '--'), // pnpm forwards it
    options: {
      version: { type: 'string' },
      'cleanup-for': { type: 'string' },
      'dry-run': { type: 'boolean' },
      json: { type: 'boolean' },
      'no-fetch': { type: 'boolean' },
      help: { type: 'boolean' },
    },
    allowPositionals: true,
  })
  const empty = Object.entries(values).find(([, v]) => v === '')
  if (empty) throw new Error(`Empty value for --${empty[0]}`)
  const extra = positionals[values['cleanup-for'] ? 0 : 1]
  if (extra) throw new Error(`Unexpected argument: ${extra}`)
  return { values, channel: CHANNELS.find(c => c === positionals[0]) }
}

/** origin/main after a tag+main fetch; `local` (CI, already on main) uses HEAD. */
function readHead(local: boolean): string {
  if (local) return sh('git', ['rev-parse', 'HEAD'])
  sh('git', ['fetch', '--tags', '--force', 'origin', 'main'])
  return sh('git', ['rev-parse', 'origin/main'])
}

function printCleanup(version: string): number {
  console.log(JSON.stringify(predecessors(version, Object.keys(readTags()))))
  return 0
}

/** Prints the plan; dispatches unless `run` is absent (dry run). */
function announce(
  plan: Extract<ReturnType<typeof planRelease>, { ok: true }>,
  channel: Channel,
  run: { version: string | undefined } | undefined,
): void {
  console.log(`Release ${plan.tag} (${channel}, base ${plan.base})`)
  console.log(`Cleanup after publish: ${plan.predecessors.join(', ') || 'none'}`)
  if (run) dispatch(channel, run.version)
}

export function main(argv = process.argv.slice(2)): number {
  let parsed: ReturnType<typeof parse>
  try {
    parsed = parse(argv)
  } catch (e) {
    console.error(`${(e as Error).message}\n${USAGE}`)
    return 1
  }
  const { values, channel } = parsed
  if (values.help) {
    console.log(USAGE)
    return 0
  }
  if (values['cleanup-for']) return printCleanup(values['cleanup-for'])
  if (!channel) {
    console.error(USAGE)
    return 1
  }
  const head = readHead(!!values['no-fetch']) // fetch first: tags read below must be current
  const plan = planRelease({
    channel,
    tags: readTags(),
    tagParents: readTagParents(),
    bumps: readBumps(),
    head,
    override: values.version,
  })
  const json = values.json
  if (json) console.log(JSON.stringify(plan))
  if (!plan.ok) {
    console.error(`Refused: ${plan.error}`)
    return 1
  }
  if (!json) announce(plan, channel, values['dry-run'] ? undefined : { version: values.version })
  return 0
}

if (require.main === module) process.exit(main())
