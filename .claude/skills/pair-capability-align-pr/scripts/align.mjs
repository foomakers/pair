import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { existsSync, realpathSync } from 'node:fs'

function align(request) {
  const { worktree, remote, ref, expectedHead, baseRef, baseSha } = request
  if (![worktree, remote, ref, expectedHead, baseRef, baseSha].every(v => typeof v === 'string' && v.length)) throw Error('Missing alignment input')
  const validRef = value => /^refs\/heads\/[\w./-]+$/.test(value) && !value.includes('..') && !value.includes('//') && !value.endsWith('.') && value.split('/').every(part => !part.startsWith('.') && !part.endsWith('.lock'))
  const validRemote = !remote.startsWith('-') && !/[\s\x00-\x1f\x7f]/.test(remote) && !remote.includes('::') && (!remote.includes('://') || /^(https?|ssh|git):\/\//.test(remote))
  if (!validRef(ref) || !validRef(baseRef) || !/^[a-f0-9]{40,64}$/.test(expectedHead) || !/^[a-f0-9]{40,64}$/.test(baseSha) || !validRemote) throw Error('Invalid ref, remote or SHA')
  const run = (...args) => spawnSync('git', args, { cwd: worktree, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 })
  const failureReason = (result, fallback) => result.error?.message || result.stderr?.trim() || fallback
  const git = (...args) => {
    const result = run(...args)
    if (result.status !== 0) throw Error(failureReason(result, `git ${args[0]} failed`))
    return result.stdout.trim()
  }
  const repository = url => {
    const match = /^(?:https?:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(url)
    return match ? `github:${match[1].toLowerCase()}` : /^(?:[\w+.-]+:\/\/|[^/]+:)/.test(url) ? url : realpathSync(resolve(worktree, url))
  }
  const configured = run('remote', 'get-url', '--all', remote)
  if (configured.error) throw configured.error
  const fetchUrls = configured.status === 0 ? configured.stdout.trim().split('\n') : [remote]
  const pushUrls = configured.status === 0 ? git('remote', 'get-url', '--push', '--all', remote).split('\n') : [remote]
  if (fetchUrls.length !== 1 || pushUrls.length !== 1 || repository(fetchUrls[0]) !== repository(pushUrls[0])) throw Error('Remote push URL does not match fetch URL')
  if (request.repository && repository(fetchUrls[0]) !== `github:${request.repository.toLowerCase()}`) throw Error('Remote does not match PR repository')
  const destination = pushUrls[0]
  const remoteSha = name => {
    const lines = git('ls-remote', '--refs', '--', remote, name).split('\n').filter(Boolean)
    const match = lines.map(line => line.split(/\s+/)).find(([, found]) => found === name)
    return match?.[0]
  }
  if (['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'BISECT_LOG'].some(name => existsSync(resolve(worktree, git('rev-parse', '--git-path', name))))) throw Error('Git operation in progress')
  if (git('status', '--porcelain', '--untracked-files=all')) throw Error('Worktree is dirty')
  if (git('symbolic-ref', '-q', 'HEAD') !== ref || git('rev-parse', 'HEAD') !== expectedHead) throw Error('Worktree does not match expected PR ref and head')
  if (remoteSha(ref) !== expectedHead) throw Error('Remote PR head changed')
  if (remoteSha(baseRef) !== baseSha) throw Error('Remote base changed')
  git('fetch', '--no-tags', '--', remote, baseRef)
  if (git('rev-parse', 'FETCH_HEAD') !== baseSha) throw Error('Fetched base changed')
  const ancestor = run('merge-base', '--is-ancestor', baseSha, expectedHead)
  if (ancestor.status === 0) return { status: 'unchanged', head: expectedHead }
  if (ancestor.status !== 1) throw Error(failureReason(ancestor, 'Cannot check base ancestry'))
  const paths = (...args) => {
    const result = run(...args)
    if (result.status !== 0) throw Error(failureReason(result, `git ${args[0]} failed`))
    return result.stdout.split('\0').filter(Boolean)
  }
  const ignored = paths('ls-files', '--others', '--ignored', '--exclude-standard', '-z')
  const incoming = paths('diff', '--name-only', '-z', expectedHead, baseSha)
  if (ignored.some(local => incoming.some(path => local === path || local.startsWith(`${path}/`) || path.startsWith(`${local}/`)))) throw Error('Incoming changes overlap ignored local files')
  const merge = run('merge', '--no-edit', '--no-overwrite-ignore', baseSha)
  if (merge.status !== 0) {
    const reason = failureReason(merge, 'Merge failed')
    const paths = git('diff', '--name-only', '--diff-filter=U', '-z').split('\0').filter(Boolean)
    const abort = run('merge', '--abort')
    if (abort.status !== 0 || git('rev-parse', 'HEAD') !== expectedHead || git('status', '--porcelain', '--untracked-files=all')) {
      throw Error([reason, 'Merge failed and worktree was not restored', failureReason(abort, '')].filter(Boolean).join('. '))
    }
    if (paths.length && !merge.error) return { status: 'conflict', paths }
    throw Error(reason)
  }
  const newHead = git('rev-parse', 'HEAD')
  const push = run('push', `--force-with-lease=${ref}:${expectedHead}`, '--', destination, `${newHead}:${ref}`)
  if (push.status !== 0) {
    const reason = failureReason(push, 'Push failed')
    let rollbackReason
    // Do not discard work introduced by hooks or another process.
    if (git('rev-parse', 'HEAD') === newHead && !git('status', '--porcelain', '--untracked-files=all')) {
      // Checkout refuses ignored or untracked files that would be overwritten, including
      // files created after the cleanliness check. Move the branch only after it succeeds.
      let rollback = run('checkout', '--detach', '--no-overwrite-ignore', expectedHead)
      if (rollback.status === 0) rollback = run('update-ref', ref, expectedHead, newHead)
      if (rollback.status === 0) rollback = run('symbolic-ref', 'HEAD', ref)
      if (rollback.status === 0) throw Error(reason)
      rollbackReason = failureReason(rollback, '')
    }
    const head = git('rev-parse', 'HEAD')
    const branch = git('rev-parse', ref)
    const attached = git('rev-parse', '--abbrev-ref', 'HEAD') !== 'HEAD'
    throw Error([reason, rollbackReason, `Rollback incomplete. Recovery required: HEAD ${head} is ${attached ? 'attached' : 'detached'}; ${ref} is ${branch}. Preserve local work and inspect the branch before reattaching or retrying.`].filter(Boolean).join('. '))
  }
  return { status: 'updated', oldHead: expectedHead, newHead, baseSha }
}

try {
  console.log(JSON.stringify(align(JSON.parse(process.argv[2]))))
} catch (error) {
  console.log(JSON.stringify({ status: 'error', reason: error.message }))
}
