import { execFileSync } from 'node:child_process'

type SessionFiles = {
  readFileSync(path: string): string
  realpathSync(path: string): string
}

// Darwin's KERN_PROCARGS2 returns the original NUL-delimited argv. ps flattens it,
// losing the boundary around a plugin path with spaces. Stop before the environment.
const darwinArgv = String.raw`
my $mib = pack('i*', 1, 49, int($ARGV[0])); # CTL_KERN, KERN_PROCARGS2, pid
my $data = "\0" x 1048576;
my $size = pack('J', length($data));
exit 1 if syscall(202, $mib, 3, $data, $size, 0, 0) != 0; # SYS_sysctl
my $argc = unpack('i', $data);
my $argv = substr($data, 4, unpack('J', $size) - 4);
$argv =~ s/^[^\0]+\0+//; # Executable path and padding before argv
print join("\0", (split(/\0/, $argv, -1))[0 .. $argc - 1]);
`

function sessionDirectory(fs: SessionFiles, pid: string): string | undefined {
  const projectDir = process.env['CLAUDE_PROJECT_DIR']
  if (projectDir) return projectDir
  try {
    if (process.platform === 'linux') return fs.realpathSync(`/proc/${pid}/cwd`)
    const output = execFileSync('/usr/sbin/lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn0'], {
      encoding: 'utf8',
      timeout: 1_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return output
      .split('\0')
      .find(field => field.startsWith('n/'))
      ?.slice(1)
  } catch {
    return undefined
  }
}

export function claudeSessionLaunch(fs: SessionFiles) {
  // Claude provides its PID to command tools and hooks.
  const pid = process.env['CLAUDE_PID']
  if (!pid || !/^[1-9]\d{0,9}$/.test(pid) || Number(pid) > 2_147_483_647) return undefined
  try {
    let argv: string
    if (process.platform === 'linux') argv = fs.readFileSync(`/proc/${pid}/cmdline`)
    else if (process.platform === 'darwin')
      argv = execFileSync('/usr/bin/perl', ['-e', darwinArgv, pid], {
        encoding: 'utf8',
        timeout: 1_000,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
    else return undefined
    return { args: argv.split('\0').slice(1), directory: () => sessionDirectory(fs, pid) }
  } catch {
    return undefined
  }
}
