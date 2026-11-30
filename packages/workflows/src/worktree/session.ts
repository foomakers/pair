import { spawnSync } from 'node:child_process'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type { CardState } from '../grammar'
import { prepareCardWorktree } from './index'

type Card = {
  readonly id: string
  readonly title: string | null
  readonly body: string
  readonly labels: readonly string[]
  readonly closed: boolean
  readonly boardState: string | null
  readonly boardError?: string
  readonly assignees?: readonly string[]
}

function git(cwd: string, ...args: string[]): string | undefined {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : undefined
}

/** The first worktree in Git's porcelain output is the primary checkout. */
export function sessionMain(cwd: string): string {
  const listed = git(cwd, 'worktree', 'list', '--porcelain', '-z')?.split('\0')[0]?.slice(9)
  const unresolved = () =>
    new Error(`main-checkout-unresolved: cannot find the main checkout from ${cwd}`)
  if (!listed) throw unresolved()
  const common = git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir')
  const linked = git(cwd, 'rev-parse', '--absolute-git-dir') !== common
  const main = (linked && git(cwd, 'config', '--path', '--get', 'pair.mainCheckout')) || listed
  if (
    !isAbsolute(main) ||
    !common ||
    git(main, 'rev-parse', '--absolute-git-dir') !== common ||
    git(main, 'rev-parse', '--show-toplevel') !== main
  )
    throw unresolved()
  return main
}

/** Authoring also runs in temporary directories outside Git. */
export const diagnosticMain = (cwd: string): string =>
  git(cwd, 'rev-parse', '--git-common-dir') ? sessionMain(cwd) : cwd

function script<T>(scripts: string, cwd: string, file: string, args: string[]): T {
  const result = spawnSync(process.execPath, [join(scripts, file), ...args], {
    cwd,
    encoding: 'utf8',
    timeout: args[0] === 'card-comment-support' ? 5_000 : 90_000,
  })
  if (result.error) throw result.error
  try {
    const value = JSON.parse(result.stdout) as T & {
      error?: string
      halt?: string
      detail?: string
    }
    if (value.error !== undefined) throw new Error(value.error)
    if (result.status === 0) return value
    if (value.halt !== undefined && value.detail !== undefined)
      throw new Error(`${value.halt}: ${value.detail}`)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  throw new Error(`${file} failed: ${result.stderr.trim() || result.stdout.trim()}`)
}

/** Ask the installed adapter about local capability without contacting the tracker. */
export function canCommentOnCard(scripts: () => string, cwd: string): boolean {
  try {
    return script<unknown>(scripts(), cwd, 'workflow-facts.mjs', ['card-comment-support']) === true
  } catch {
    return false
  }
}

export function sessionCard(scripts: string, main: string, story: string, owners = false): Card {
  if (!owners) return script(scripts, main, 'workflow-facts.mjs', ['workflow-card', story])
  const { cards } = script<{ cards: readonly (Card & { error?: string })[] }>(
    scripts,
    main,
    'workflow-facts.mjs',
    ['workflow-cards', '', JSON.stringify({ cards: story })],
  )
  const [view] = cards
  if (view?.assignees === undefined)
    throw new Error(view?.error ?? `assignees unavailable for card ${story}`)
  return view
}

export function sessionCardStatus(authority: string, main: string, view: Card) {
  const { title, body, boardState } = view
  return script<{ macrostate: CardState | null }>(dirname(authority), main, basename(authority), [
    'resolve',
    main,
    JSON.stringify({ title: title ?? '', body, boardState }),
  ]).macrostate
}

export function sessionBoardMacrostate(authority: string, main: string, boardState: string) {
  return script<{ macrostate: CardState | null }>(dirname(authority), main, basename(authority), [
    'macrostate',
    main,
    boardState,
  ]).macrostate
}

export const sessionPrHead = (scripts: string, main: string, pr: number): string =>
  script<{ head: string }>(scripts, main, 'workflow-facts.mjs', ['workflow-pr-head', String(pr)])
    .head

export const sessionPrLabels = (scripts: string, main: string, pr: number): readonly string[] =>
  script<{ labels: readonly string[] }>(scripts, main, 'workflow-facts.mjs', [
    'pr-labels',
    String(pr),
  ]).labels

function branchFor(scripts: string, main: string, story: string, title: () => string): string {
  const pattern = `feature/US-${story}-*`
  const local = git(main, 'branch', '--list', pattern, '--format=%(refname:short)')?.split('\n')[0]
  const remote = git(
    main,
    'branch',
    '--list',
    '--remotes',
    `origin/${pattern}`,
    '--format=%(refname:lstrip=3)',
  )?.split('\n')[0]
  return (
    local ||
    remote ||
    script<{ branch: string }>(scripts, main, 'worktree.mjs', [
      'branch',
      '--id',
      story,
      '--title',
      title(),
    ]).branch
  )
}

interface SessionWorktreeInput {
  main: string
  story: string
  title: () => string
  adoption: string
  setup?: (main: string, cwd: string) => Promise<string | undefined>
}

export function sessionWorktree(scripts: string, input: SessionWorktreeInput): Promise<string> {
  const { main, story, title, adoption } = input
  const dispatch = <T>(...args: string[]) => script<T>(scripts, main, 'worktree.mjs', args)
  const { root } = dispatch<{ root: string }>('root', '--main', main)
  const declared = /`base-branch`\s*:\s*`([^`]+)`/.exec(adoption)?.[1] ?? 'main'
  const base = git(main, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${declared}`)
    ? `origin/${declared}`
    : declared
  const setup = /\*\*`worktree-setup-command`\*\*:\s*`([^`]+)`/.exec(adoption)?.[1]?.trim()
  const defaultBranch = branchFor(scripts, main, story, title)

  return prepareCardWorktree(
    { main, story, base, worktreeRoot: root },
    {
      worktree: ({ branch }) =>
        dispatch(
          'worktree',
          '--main',
          main,
          '--story',
          story,
          '--base',
          base,
          '--branch',
          branch,
          '--worktree-root',
          root,
        ),
      resolveBranch: pr =>
        pr === undefined
          ? defaultBranch
          : script<string>(scripts, main, 'workflow-facts.mjs', ['pr-branch', String(pr)]),
      async linkedPr() {
        return script<number>(scripts, main, 'workflow-facts.mjs', ['linked-pr', story])
      },
      setup:
        input.setup ??
        (async (_main, cwd) => {
          return setup === undefined ? undefined : setupWorktree(setup, cwd)
        }),
    },
  )
}

function setupWorktree(command: string, cwd: string): string | undefined {
  const result = spawnSync(command, { cwd, shell: true, encoding: 'utf8', timeout: 20 * 60_000 })
  if (result.status === 0) return undefined
  const tail = (result.stderr || result.stdout).trim().split('\n').slice(-5).join('\n')
  return result.error?.message ?? `exited ${String(result.status ?? result.signal)} ${tail}`.trim()
}
