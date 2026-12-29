import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const lockfile = /(?:^|\/)(?:[^/]+\.lock(?:b|file)?|\.terraform\.lock\.hcl|(?:pnpm-lock|shrinkwrap|conda-lock)\.ya?ml|(?:package-lock|npm-shrinkwrap|packages\.lock)\.json|go\.(?:work\.)?sum|Package\.resolved)$/i
const mirror = /^(?:\.claude\/(?:skills|agents|workflows)|\.github\/agents|\.(?:github|agents?|cursor|windsurf)\/skills|\.pair\/knowledge)(?:\/|$)/
const generated = ['AGENTS.md', 'CLAUDE.md', '.pair/llms.txt']

export function blockedPaths(paths) {
  return paths.filter(path => lockfile.test(path) || mirror.test(path) || generated.includes(path))
}

function gitCommands(worktree) {
  const run = (...args) => spawnSync('git', args, { cwd: worktree, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 })
  const git = (...args) => {
    const result = run(...args)
    if (result.status !== 0) throw Error(result.error?.message || result.stderr?.trim() || `git ${args[0]} failed`)
    return result.stdout.trimEnd()
  }
  return { run, git }
}

const transport = /^(?:[\w+.-]+:\/\/|[^/]+:)/

function destination(git, { remote, repository, worktree }) {
  const identity = url => {
    const match = /^(?:https?:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(url)
    if (match) return `github:${match[1].toLowerCase()}`
    return transport.test(url) ? url : realpathSync(resolve(worktree, url))
  }
  const fetch = git('remote', 'get-url', '--all', remote)
  const push = git('remote', 'get-url', '--push', '--all', remote)
  if (fetch.includes('\n') || push.includes('\n') || identity(fetch) !== identity(push)) throw Error('Remote push URL does not match fetch URL')
  if (repository && identity(push) !== `github:${repository.toLowerCase()}`) throw Error('Remote does not match PR repository')
  return push
}

function checkRefs(git, { remote, ref, expectedHead, baseRef, baseSha }) {
  const refs = git('ls-remote', '--refs', '--', remote, ref, baseRef).split('\n')
  if (!refs.includes(`${expectedHead}\t${ref}`)) throw Error('Remote PR head changed')
  if (!refs.includes(`${baseSha}\t${baseRef}`)) throw Error('Remote base changed')
}

const names = output => output.split('\0').filter(Boolean)
const samePaths = (actual, reported) => actual.length === reported.length && actual.every(path => reported.includes(path))
const dirty = git => git('status', '--porcelain', '--untracked-files=all')

function start({ git, run }, request, stateFile) {
  const { remote, expectedHead, baseRef, baseSha, paths } = request
  const blocked = blockedPaths(paths)
  if (blocked.length) return { status: 'blocked', paths: blocked }
  const operations = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'BISECT_LOG']
  if (operations.some(name => existsSync(join(dirname(stateFile), name)))) throw Error('Git operation in progress')
  if (dirty(git)) throw Error('Worktree is dirty')
  const target = destination(git, request)
  checkRefs(git, request)
  git('fetch', '--no-tags', '--', remote, baseRef)
  if (git('rev-parse', 'FETCH_HEAD') !== baseSha) throw Error('Fetched base changed')
  const ignored = names(git('ls-files', '--others', '--ignored', '--exclude-standard', '-z'))
  const incoming = names(git('diff', '--name-only', '--no-renames', '-z', expectedHead, baseSha))
  if (ignored.some(local => incoming.some(path => local === path || local.startsWith(`${path}/`) || path.startsWith(`${local}/`)))) throw Error('Incoming changes overlap ignored local files')
  const merge = run('merge', '--no-ff', '--no-commit', '--no-overwrite-ignore', baseSha)
  try {
    const conflicts = names(git('diff', '--name-only', '--diff-filter=U', '-z'))
    if (merge.status !== 1 || !conflicts.length) throw Error(merge.error?.message || merge.stderr?.trim() || 'Expected a conflicting merge')
    if (!samePaths(conflicts, paths)) throw Error('Conflicts differ from the reported paths')
    // ort records the automatic merge before any edits, including all cleanly merged files.
    const tree = git('rev-parse', '--verify', 'AUTO_MERGE^{tree}')
    const unmerged = names(git('ls-files', '-u', '-z'))
    writeFileSync(stateFile, JSON.stringify({ request, target, tree, unmerged }), { flag: 'wx', mode: 0o600 })
    return { status: 'conflict', paths: conflicts }
  } catch (error) {
    if (run('rev-parse', '--verify', 'MERGE_HEAD').status === 0) git('merge', '--abort')
    throw error
  }
}

// A leftover separator underlines text that was already there. A heading is new text, or a parent has it.
function isHeading(git, { tree, unmerged }, path, [text, underline]) {
  if (!/\.m(?:dx?|arkdown)$/i.test(path) || !/^=+\s*$/.test(underline) || !text?.trim()) return false
  const lines = object => git('cat-file', 'blob', object).split(/\r?\n/)
  if (!lines(`${tree}:${path}`).includes(text)) return true
  return unmerged.some(entry => {
    const [, oid, stage] = entry.slice(0, entry.indexOf('\t')).split(' ')
    if (stage === '1' || entry.slice(entry.indexOf('\t') + 1) !== path) return false
    return lines(oid).some((line, index, all) => line === text && all[index + 1] === underline)
  })
}

function checkMarkers(git, staged, paths, saved) {
  // Scan staged blobs only. A resolution can delete a conflicted file.
  for (const entry of names(git('--literal-pathspecs', 'ls-tree', '-z', staged, '--', ...paths))) {
    const [, type, oid] = entry.slice(0, entry.indexOf('\t')).split(' ')
    if (type !== 'blob') continue
    const path = entry.slice(entry.indexOf('\t') + 1)
    const attr = git('check-attr', '--cached', '-z', 'conflict-marker-size', '--', path)
    const size = Number.parseInt(attr.split('\0')[2], 10)
    const width = size > 0 ? size : 7
    const lines = git('cat-file', 'blob', oid).split(/\r?\n/)
    for (const [index, line] of lines.entries()) {
      const marker = /^([<>=|])\1*(?=\s|$)/.exec(line)
      if (!marker || marker[0].length < width) continue
      if (isHeading(git, saved, path, [lines[index - 1], line])) continue
      throw Error('Conflict markers remain')
    }
  }
}

function verifiedTree({ git }, saved, paths) {
  if (git('diff', '--name-only', '-z') || git('ls-files', '--others', '--exclude-standard', '-z')) throw Error('Unstaged or untracked changes')
  const staged = git('write-tree')
  const edits = names(git('diff-tree', '-r', '--no-renames', '--name-only', '-z', saved.tree, staged))
  if (edits.some(path => !paths.includes(path))) throw Error('Changes outside the reported conflicts')
  checkMarkers(git, staged, paths, saved)
  return staged
}

// The lease covers only the pushed ref. The base can move while the push and its hooks run,
// so check both refs again and withdraw a head merged from a stale base.
function guardedPush(git, request, target, newHead) {
  const { ref, expectedHead } = request
  const push = (from, to, ...options) => git('push', ...options, `--force-with-lease=${ref}:${from}`, '--', target, `${to}:${ref}`)
  push(expectedHead, newHead)
  try {
    checkRefs(git, { ...request, expectedHead: newHead })
  } catch (error) {
    try {
      // The old head was already published. A failing hook must not keep the stale one.
      push(newHead, expectedHead, '--no-verify')
    } catch (cause) {
      throw Error(`${error.message}. Published head ${newHead} was not withdrawn: ${cause.message}`)
    }
    throw error
  }
}

function publish(commands, request, stateFile) {
  const { git } = commands
  const { ref, expectedHead, baseSha, paths } = request
  const saved = JSON.parse(readFileSync(stateFile, 'utf8'))
  if (git('rev-parse', 'MERGE_HEAD') !== saved.request.baseSha || git('rev-parse', 'AUTO_MERGE^{tree}') !== saved.tree) throw Error('Resolution merge changed')
  let newHead
  try {
    const fields = ['ref', 'expectedHead', 'baseRef', 'baseSha', 'remote', 'repository']
    if (fields.some(key => saved.request[key] !== request[key]) || !samePaths(saved.request.paths, paths)) throw Error('Resolution request changed')
    if (request.action === 'abort') throw Error('Resolution cancelled')
    const staged = verifiedTree(commands, saved, paths)
    git('commit', '--no-edit')
    newHead = git('rev-parse', 'HEAD')
    if (git('show', '-s', '--format=%P %T', newHead) !== `${expectedHead} ${baseSha} ${staged}` || dirty(git)) throw Error('Unexpected merge commit or local changes')
    const target = destination(git, request)
    if (target !== saved.target) throw Error('Remote changed')
    checkRefs(git, request)
    guardedPush(git, request, target, newHead)
    return { status: 'updated', oldHead: expectedHead, newHead, baseSha, paths }
  } catch (error) {
    try {
      if (git('symbolic-ref', '-q', 'HEAD') !== ref || git('rev-parse', 'HEAD') !== (newHead || expectedHead)) throw Error('Local branch changed')
      if (!newHead) git('merge', '--abort')
      else {
        if (dirty(git)) throw Error('Local edits after commit')
        git('checkout', '--detach', '--no-overwrite-ignore', expectedHead)
        git('update-ref', ref, expectedHead, newHead)
        git('symbolic-ref', 'HEAD', ref)
      }
      if (dirty(git)) throw Error('Local edits remain')
    } catch (restore) {
      throw Error(`${error.message}. Recovery required for ${ref}: ${restore.message}`)
    }
    throw error
  } finally {
    unlinkSync(stateFile)
  }
}

function resolveConflicts(request) {
  const { action, worktree, remote, ref, expectedHead, baseRef, baseSha, paths } = request
  const text = value => typeof value === 'string' && value.length > 0 && !value.includes('\0')
  if (!['start', 'publish', 'abort'].includes(action) || ![worktree, remote, ref, baseRef, expectedHead, baseSha].every(text)) throw Error('Invalid resolution request')
  if (!Array.isArray(paths) || !paths.length || !paths.every(text)) throw Error('Missing conflict paths')
  if (ref === baseRef) throw Error('PR and base must be different branches')
  if (!/^[\w.][\w.-]*$/.test(remote) || ![expectedHead, baseSha].every(sha => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha))) throw Error('Invalid remote or SHA')
  const commands = gitCommands(worktree)
  const { git } = commands
  for (const name of [ref, baseRef]) {
    if (!name.startsWith('refs/heads/')) throw Error('Invalid branch')
    git('check-ref-format', name)
  }
  if (git('symbolic-ref', '-q', 'HEAD') !== ref || git('rev-parse', 'HEAD') !== expectedHead) throw Error('Worktree does not match expected PR ref and head')
  const stateFile = join(git('rev-parse', '--absolute-git-dir'), 'pair-resolution.json')
  return action === 'start' ? start(commands, request, stateFile) : publish(commands, request, stateFile)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(resolveConflicts(JSON.parse(process.argv[2]))))
  } catch (error) {
    console.log(JSON.stringify({ status: 'error', reason: error.message }))
  }
}
