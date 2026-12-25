import { execFileSync } from 'child_process'
import type { FileSystemService } from '@pair/content-ops'
import { fleetFile, writeJson } from './local'

export interface TrackedRepo {
  readonly repo: string
  readonly path: string
}

/** Trimmed output of `git -C <path> <args>`, or undefined when git fails. */
type Git = (path: string, ...args: string[]) => string | undefined

const runGit: Git = (path, ...args) => {
  try {
    return execFileSync('git', ['-C', path, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return undefined
  }
}

// Exactly `owner/name` after the host: the protocol cannot hold nested groups.
const REMOTE = /^(?:[A-Za-z+]+:\/\/[^/\s]+\/|[^@\s]+@[^:\s]+:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/

export function readRepos(fs: FileSystemService): TrackedRepo[] {
  const file = fleetFile(fs, 'repos.json')
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : []
}

/** Follows the repository holding `path` and returns every followed one. */
export async function trackRepo(
  fs: FileSystemService,
  path: string,
  git: Git = runGit,
): Promise<TrackedRepo[]> {
  const root = git(path, 'rev-parse', '--show-toplevel')
  if (!root) throw new Error(`${path} is not a git repository`)
  const origin = git(root, 'remote', 'get-url', 'origin')
  if (!origin) throw new Error(`${path} has no \`origin\` remote`)
  // The URL is never echoed: it may hold credentials.
  const repo = REMOTE.exec(origin)?.[1]
  if (!repo)
    throw new Error(`The \`origin\` remote of ${path} does not name an owner/name repository`)
  const repos = [...readRepos(fs).filter(tracked => tracked.path !== root), { repo, path: root }]
  await writeJson(fs, 'repos.json', repos)
  return repos
}
