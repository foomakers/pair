import type { HostProcess } from '@pair/workflows/cli'
import { runHostProcess } from './host-process'

const macRuntime = ['/bin', '/usr/bin', '/usr/lib', '/System', '/opt/homebrew', '/usr/local']

function macSandbox(worktree: string): string[] {
  const path = (root: string) => `(subpath ${JSON.stringify(root)})`
  const reads = [...macRuntime, worktree].map(path).join(' ')
  return [
    '/usr/bin/sandbox-exec',
    '-p',
    `(version 1)
(deny default)
(allow process-exec process-fork sysctl-read file-read-metadata)
(allow file-read* (literal "/") ${reads} (literal "/dev/null") (literal "/dev/urandom"))
(allow file-write* ${path(worktree)} (literal "/dev/null"))`,
  ]
}

function linuxSandbox(worktree: string): string[] {
  return [
    '/usr/bin/bwrap',
    '--unshare-all',
    '--die-with-parent',
    '--new-session',
    '--ro-bind',
    '/usr',
    '/usr',
    '--ro-bind',
    '/bin',
    '/bin',
    '--ro-bind-try',
    '/lib',
    '/lib',
    '--ro-bind-try',
    '/lib64',
    '/lib64',
    '--ro-bind-try',
    '/etc/ld.so.cache',
    '/etc/ld.so.cache',
    '--dev',
    '/dev',
    '--proc',
    '/proc',
    '--tmpfs',
    '/tmp',
    '--bind',
    worktree,
    worktree,
    '--chdir',
    worktree,
    '--',
  ]
}

export function supervisorGateProcess(worktree: string): HostProcess {
  return async (bin, args, _cwd, options) => {
    const sandbox = { darwin: macSandbox, linux: linuxSandbox }[
      process.platform as 'darwin' | 'linux'
    ]
    if (bin !== 'sh' || sandbox === undefined)
      return { status: 1, stdout: '', stderr: 'No isolated runner for this supervisor gate' }
    return runHostProcess(
      '/usr/bin/env',
      [
        '-i',
        'PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
        `TMPDIR=${worktree}`,
        ...sandbox(worktree),
        '/bin/sh',
        ...args,
      ],
      worktree,
      options,
    )
  }
}
