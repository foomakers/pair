import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
import {
  call,
  cases,
  isReal,
  scripts,
  type Case,
  type Reply,
} from '../../../test-utils/host-pm-recovery-cases'
import { resolve as resolveTestDir } from 'node:path'

const TEST_DIR = resolveTestDir(__dirname, '..')

// #601 AC1/AC4: real adapters over a real sh/curl executable fixture; only host binaries and time are fake. Module-lane twin: host-pm-recovery.test.ts.
const root = resolve(TEST_DIR, '../../../../..')

const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`
function fixture(replies: Reply[]) {
  const dir = mkdtempSync(join(tmpdir(), 'pair-pm-recovery-'))
  const bin = join(dir, 'host')
  writeFileSync(join(dir, 'count'), '0')
  const emit = (r: Reply) =>
    `printf '%s' ${quote(r.stdout)}; printf '%s' ${quote(r.stderr)} >&2; exit ${r.code}`
  writeFileSync(
    bin,
    `#!/bin/sh\nread n < ${quote(join(dir, 'count'))}\nn=$((n+1))\nprintf '%s' "$n" > ${quote(join(dir, 'count'))}\nprintf '%s\\n' "$@" > ${quote(dir)}/args-$n\ncase "$1" in -sS) /bin/cat > ${quote(dir)}/input-$n ;; esac\ncase "$n" in\n${replies.map((r, i) => `${i + 1}) ${emit(r)} ;;`).join('\n')}\n*) ${emit(replies[replies.length - 1]!)} ;;\nesac\n`,
  )
  if (replies.some(reply => reply.headers)) headerFixture(bin, dir, replies)
  chmodSync(bin, 0o755)
  writeFileSync(join(dir, 'gh'), '#!/bin/sh\nexit 91\n')
  chmodSync(join(dir, 'gh'), 0o755)
  return { dir, bin }
}

function readHeaderCount(dir: string) {
  try {
    return readFileSync(join(dir, 'headers-delivered'), 'utf8')
  } catch {
    return '0'
  }
}
function headerResponse(reply: Reply) {
  const at = reply.stdout.lastIndexOf('\n')
  const status = reply.stdout.slice(at + 1)
  const headers = `HTTP/1.1 ${status} Fixture\r\n${Object.entries(reply.headers ?? {})
    .map(([key, value]) => `${key}: ${value}\r\n`)
    .join('')}\r\n`
  const retryAfter = reply.headers?.['Retry-After'] ?? ''
  const headerJson = JSON.stringify(
    Object.fromEntries(
      Object.entries(reply.headers ?? {}).map(([key, value]) => [key.toLowerCase(), [value]]),
    ),
  )
  return `headers=${quote(headers)}
if [ "$include" = 1 ]; then printf '%s' "$headers"; delivered=1; fi
if [ -n "$dump" ]; then
  if [ "$dump" = - ]; then printf '%s' "$headers"; else printf '%s' "$headers" > "$dump"; fi
  delivered=1
fi
case "$format" in *'%header{'*|*'%{header_json}'*) delivered=1 ;; esac
replace '%{http_code}' ${quote(status)}
replace '%{response_code}' ${quote(status)}
replace '%header{retry-after}' ${quote(retryAfter)}
replace '%header{Retry-After}' ${quote(retryAfter)}
replace '%{header_json}' ${quote(headerJson)}
if [ "$delivered" = 1 ]; then printf '%s' "$n" > "$dir/headers-delivered"; fi
printf '%s' ${quote(reply.stdout.slice(0, at))}
printf '%b' "$format"
printf '%s' ${quote(reply.stderr)} >&2
exit ${reply.code}`
}
function headerFixture(bin: string, dir: string, replies: Reply[]) {
  writeFileSync(
    bin,
    `#!/bin/sh
dir=${quote(dir)}
read n < "$dir/count"
n=$((n+1))
printf '%s' "$n" > "$dir/count"
printf '%s\\n' "$@" > "$dir/args-$n"
/bin/cat > "$dir/input-$n"
dump=''; include=0; format=''; delivered=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    -D|--dump-header) shift; dump=$1 ;;
    --dump-header=*) dump=\${1#--dump-header=} ;;
    -i|--include) include=1 ;;
    -w|--write-out) shift; format=$1 ;;
  esac
  shift
done
replace() {
  case "$format" in *"$1"*) format="\${format%%"$1"*}$2\${format#*"$1"}" ;; esac
}
case "$n" in
${replies.map((reply, i) => `${i + 1}) ${headerResponse(reply)} ;;`).join('\n')}
*) ${headerResponse(replies[replies.length - 1]!)} ;;
esac
`,
  )
}

async function runAdapter(row: Case) {
  const { default: definition } = await import(
    pathToFileURL(resolve(root, scripts, `host/${row.host}.mjs`)).href
  )
  const f = fixture(row.replies)
  const delays: number[] = []
  const timeouts: number[] = []
  const requests: string[] = []
  let elapsed = 0
  let attempts = 0
  vi.stubEnv('LINEAR_API_KEY', 'fixture-not-a-secret')
  vi.stubEnv('PATH', `${f.dir}:/usr/bin:/bin`)
  vi.spyOn(Date, 'now').mockImplementation(() => elapsed)
  vi.spyOn(Atomics, 'wait').mockImplementation((_array, _index, _value, ms) => {
    delays.push(Number(ms))
    elapsed += row.oversleep ? 30_001 : Number(ms)
    return 'timed-out'
  })
  const spawn = childProcess.spawnSync
  vi.spyOn(childProcess, 'spawnSync').mockImplementation((...args: Parameters<typeof spawn>) => {
    if (args[0] === 'git') return spawn(...args)
    requests.push(String((args[2] as { input?: string })?.input ?? ''))
    attempts++
    const result = spawn(...args)
    if (args[0] !== 'git') {
      timeouts.push(Number((args[2] as { timeout?: number })?.timeout))
      elapsed += row.elapsedPerCall ?? 0
    }
    return result
  })
  syncBuiltinESMExports()
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  let value: unknown
  let error: unknown
  try {
    const adapter = definition.instantiate({
      azBin: f.bin,
      curlBin: f.bin,
      team: 'ENG',
      wayOfWorking: '',
    })
    try {
      value = call(adapter, row)
    } catch (caught) {
      error = caught
    }
    return {
      value,
      error,
      delays,
      timeouts,
      attempts,
      requests,
      elapsed,
      headerDelivered: Number(readHeaderCount(f.dir)),
    }
  } finally {
    vi.restoreAllMocks()
    syncBuiltinESMExports()
    vi.unstubAllEnvs()
    rmSync(f.dir, { recursive: true, force: true })
  }
}
it.each(cases.filter(isReal))('r0-3 real $id', async row => {
  const result = await runAdapter(row)
  expect(result.attempts).toBe(row.attempts)
  expect(result.delays).toEqual(row.delays)
  if (row.kind) expect(result.error).toMatchObject({ kind: row.kind, ...row.quota })
  else {
    expect(result.error).toBeUndefined()
    expect(result.value).toEqual(row.value)
  }
  expect(result.timeouts.every(ms => ms > 0 && ms <= 30_000)).toBe(true)
  if (row.requireHeader) expect(result.headerDelivered).toBeGreaterThan(0)
  if (row.expectedTimeouts) expect(result.timeouts).toEqual(row.expectedTimeouts)
  if (row.expectedElapsed !== undefined) expect(result.elapsed).toBe(row.expectedElapsed)
  if (row.operation === 'updateCard') expect(result.requests).toHaveLength(1)
})
