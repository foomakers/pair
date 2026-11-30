import { execFileSync, spawn, spawnSync } from 'child_process'
import { existsSync, readFileSync, realpathSync } from 'fs'
import { dirname, isAbsolute, join } from 'path'

/** External boundary of the main-checkout lookup: git, the disk (symlinks) and the repository probe. */
export type CheckoutIo = {
  git: (at: string, ...args: string[]) => string
  realpath: (path: string) => string
  isRepository: (cwd: string) => boolean
}

const realIo: CheckoutIo = {
  git: (at, ...args) =>
    execFileSync('git', args, {
      cwd: at,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim(),
  realpath: realpathSync,
  isRepository: cwd =>
    spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd, stdio: 'ignore' }).status === 0,
}

/**
 * The repository's MAIN checkout — never the directory the command happened to run in.
 *
 * `cycle-dispatch.mjs worktree` resolves a relative `--worktree-root` against `--main`
 * (`resolvePath(main, worktreeRoot)`), and the shipped default is `../pair-worktrees`. Run from the
 * main checkout the two coincide, which is why passing the cwd looks right; run from a worktree —
 * which is exactly what driving a canary does — `..` is already the worktree root, so the story's
 * worktree lands in `pair-worktrees/pair-worktrees/<id>`. Found by running it, not by reading it.
 *
 * `--git-common-dir` is the one answer that is the same from every worktree of a repository.
 */
export function mainCheckout(cwd: string, io: CheckoutIo = realIo): string {
  const { git, realpath: realpathSync } = io
  try {
    const common = realpathSync(git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'))
    const dir = realpathSync(git(cwd, 'rev-parse', '--absolute-git-dir'))
    if (dir === common) return realpathSync(git(cwd, 'rev-parse', '--show-toplevel'))
    let declared: string | undefined
    try {
      declared = git(cwd, 'config', '--path', '--get', 'pair.mainCheckout')
    } catch {
      /* unset */
    }
    const candidate = declared || dirname(common)
    if (
      !isAbsolute(candidate) ||
      realpathSync(git(candidate, 'rev-parse', '--show-toplevel')) !== realpathSync(candidate) ||
      realpathSync(git(candidate, 'rev-parse', '--absolute-git-dir')) !== common
    )
      throw new Error('configured checkout is not the main repository')
    return realpathSync(candidate)
  } catch (error) {
    throw new Error(
      `main-checkout-unresolved: could not resolve this repository's main checkout from ${cwd} — ` +
        `${error instanceof Error ? error.message : String(error)}; configure its absolute path with git config pair.mainCheckout <path>`,
    )
  }
}

/** `cwd` is often a test double with no git repository behind it: the policy read falls back to `cwd` itself. */
export function mainCheckoutOrCwd(cwd: string, io: CheckoutIo = realIo): string {
  try {
    return mainCheckout(cwd, io)
  } catch (error) {
    if (io.isRepository(cwd)) throw error
    return cwd
  }
}

/** `worktree-setup-command` from the main checkout's `way-of-working.md`, or `undefined` (absent ⇒ none). */
export function readWorktreeSetupCommand(main: string): string | undefined {
  const file = join(main, '.pair/adoption/tech/way-of-working.md')
  if (!existsSync(file)) return undefined
  return /\*\*`worktree-setup-command`\*\*:\s*`([^`]+)`/
    .exec(readFileSync(file, 'utf-8'))?.[1]
    ?.trim()
}

const tail = (text: string, lines = 5): string => text.trim().split('\n').slice(-lines).join('\n')

/** Runs the adopted setup command in the story worktree: `undefined` when it passed (or none is adopted), else why not. */
// Async: a minutes-long install must not freeze the live card row's ticker.
export async function runSetupCommand(
  main: string,
  worktree: string | undefined,
): Promise<string | undefined> {
  const command = readWorktreeSetupCommand(main)
  if (command === undefined || worktree === undefined) return undefined
  console.log(`  Merge gate: worktree-setup-command \`${command}\` in ${worktree}`)
  const status = await new Promise<string | number>(done => {
    const child = spawn(command, { cwd: worktree, shell: true, timeout: 20 * 60_000 })
    let out = ''
    child.stdout.on('data', chunk => (out += chunk))
    child.stderr.on('data', chunk => (out += chunk))
    child.on('error', error => done(error.message))
    child.on('close', (code, signal) =>
      done(code === 0 ? 0 : `${String(code ?? signal)}: ${tail(out) || '(no output)'}`),
    )
  })
  if (status === 0) return undefined
  const why = `worktree-setup-command \`${command}\` exited ${status}`
  console.log(`  Merge gate: ${why}`)
  return why
}
