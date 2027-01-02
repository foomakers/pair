import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolve as resolveTestDir } from 'node:path'

const TEST_DIR = resolveTestDir(__dirname, '..')

// #601 AC1/AC4: GitHub adapter + upsertByMarker recovery, fake `gh` transport (spawnSync) and fake time.
// Real-process runCli transport: host-pm-recovery.integration.test.ts.
const hostDir = resolve(
  TEST_DIR,
  '../../../../../packages/knowledge-hub/dataset/.skills/capability/workflow/scripts/host',
)
const load = async (name: string) => import(pathToFileURL(resolve(hostDir, `${name}.mjs`)).href)

type Reply = { stdout?: string; stderr?: string; code?: number }
function fakeGh(reply: (args: string[], call: number) => Reply) {
  const calls: string[][] = []
  vi.spyOn(Date, 'now').mockReturnValue(0)
  vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  vi.spyOn(childProcess, 'spawnSync').mockImplementation(((_bin: string, args: string[]) => {
    calls.push(args)
    const r = reply(args, calls.length)
    return {
      pid: 1,
      output: [null, r.stdout ?? '', r.stderr ?? ''],
      stdout: r.stdout ?? '',
      stderr: r.stderr ?? '',
      status: r.code ?? 0,
      signal: null,
    }
  }) as unknown as typeof childProcess.spawnSync)
  syncBuiltinESMExports()
  return calls
}
const ok = (stdout: string): Reply => ({ stdout })
const fail = (stderr: string): Reply => ({ stderr, code: 1 })
async function github() {
  return (await load('github')).default.instantiate({ ghBin: 'gh' })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  syncBuiltinESMExports()
})

describe('#922 AC1, AC6: host quota signals', () => {
  it.each([
    ['HTTP 429\nX-RateLimit-Reset: 600', 600_000],
    ['HTTP 429 Retry-After: 60', 60_000], // Q922-01
    ['HTTP 503 Retry-After: 301', 301_000],
    ['HTTP 429 Retry-After: Thu, 01 Jan 1970 00:06:00 GMT', 360_000],
  ] as const)('reports the reset before retrying %s', async (message, resetAt) => {
    const calls = fakeGh(() => fail(message))
    const adapter = await github()
    expect(() => adapter.readCard('922')).toThrow(
      expect.objectContaining({ kind: 'quota', resetAt, replaySafe: true }),
    )
    expect(calls).toHaveLength(1)
  })

  it('probes GitHub for the spent bucket when the error omits the reset', async () => {
    const calls = fakeGh(args =>
      args[1] === 'rate_limit'
        ? ok(
            JSON.stringify({
              resources: {
                core: { remaining: 42, reset: 900 },
                graphql: { remaining: 0, reset: 480 },
              },
            }),
          )
        : fail('GraphQL: API rate limit exceeded (RATE_LIMITED)'),
    )
    const adapter = await github()
    expect(() => adapter.readCard('922')).toThrow(
      expect.objectContaining({ kind: 'quota', resetAt: 480_000 }),
    )
    expect(calls.map(args => args.slice(0, 2))).toEqual([
      ['api', 'repos/{owner}/{repo}/issues/922'],
      ['api', 'rate_limit'],
    ])
  })

  it('preserves transient exhaustion when a probe has no usable reset', async () => {
    const calls = fakeGh(args =>
      args[1] === 'rate_limit' ? ok('{"resources":{"core":{"remaining":0}}}') : fail('HTTP 429'),
    )
    const adapter = await github()
    expect(() => adapter.readCard('922')).toThrow(
      expect.objectContaining({ kind: 'transient-exhausted' }),
    )
    expect(calls.filter(args => args[1] === 'repos/{owner}/{repo}/issues/922')).toHaveLength(4)
  })

  it('keeps a quota error when resolving a card URL over REST (#939 AC1)', async () => {
    const calls = fakeGh(() => fail('HTTP 429 Retry-After: 601'))
    const adapter = await github()
    expect(() => adapter.parseCardRef('https://github.com/foomakers/pair/issues/922')).toThrow(
      expect.objectContaining({ kind: 'quota', resetAt: 601_000, replaySafe: true }),
    )
    expect(calls[0]?.slice(0, 2)).toEqual(['api', 'repos/{owner}/{repo}'])
  })

  it('reads the Linear reset in milliseconds on a RATELIMITED GraphQL response', async () => {
    const body = JSON.stringify({ errors: [{ extensions: { code: 'RATELIMITED' } }] })
    const calls = fakeGh(() =>
      ok(`HTTP/2 200\r\nX-RateLimit-Requests-Reset: 1700000600000\r\n\r\n${body}\n200`),
    )
    const adapter = (await load('linear')).default.instantiate({ team: 'ENG', wayOfWorking: '' })
    expect(() => adapter.readCard('ENG-922')).toThrow(
      expect.objectContaining({ kind: 'quota', resetAt: 1700000600000 }),
    )
    expect(calls).toHaveLength(1)
  })

  it('marks an uncertain mutation unsafe to replay', async () => {
    const calls = fakeGh(() => fail('HTTP 429 Retry-After: 601'))
    const adapter = await github()
    expect(() => adapter.updateCard({ repo: 'foomakers/pair', id: '922', body: 'text' })).toThrow(
      expect.objectContaining({ kind: 'quota', resetAt: 601_000, replaySafe: false }),
    )
    expect(calls).toHaveLength(1)
  })
})

describe('adapter command deadline (#923 AC2)', () => {
  it('passes the declared budget to the transport and allows retry inside it', async () => {
    vi.stubEnv('PAIR_HOST_COMMAND_TIMEOUT_MS', '90000')
    const calls = fakeGh((_args, n) => (n === 1 ? fail('HTTP 503 Retry-After: 31') : ok('ready')))
    const adapter = await github()
    expect(adapter.readCard('923', { repo: 'foomakers/pair' })).toEqual({ body: 'ready' })
    expect(calls).toHaveLength(2)
    expect(vi.mocked(childProcess.spawnSync).mock.calls[0]?.[2]).toMatchObject({ timeout: 90_000 })
  })

  it('refuses a retry that would exceed the declared deadline', async () => {
    vi.stubEnv('PAIR_HOST_COMMAND_TIMEOUT_MS', '2000')
    const calls = fakeGh((_args, n) => (n === 1 ? fail('HTTP 503 Retry-After: 3') : ok('ready')))
    const adapter = await github()
    expect(() => adapter.readCard('923', { repo: 'foomakers/pair' })).toThrow(/host-transient/)
    expect(calls).toHaveLength(1)
  })
})

describe('US-601 AC4: upsertByMarker lost-create recovery', () => {
  const base = { marker: '<!-- pair:601 -->', body: 'text', max: 1000 }

  it('a lost create response is confirmed by marker read-back without a second write', async () => {
    const { upsertByMarker } = await load('adapter-kit')
    const rows: Array<{ id: number; url: string; body: string }> = []
    let writes = 0
    const result = upsertByMarker({
      ...base,
      list: () => rows,
      create: (body: string) => {
        writes++
        rows.push({ id: 1, url: 'comment/1', body })
        throw new Error('host-transient: ECONNRESET')
      },
      update: () => {
        throw new Error('unexpected update')
      },
    })
    expect(result).toMatchObject({ action: 'created', id: 1 })
    expect(writes).toBe(1)
  })

  it.each(['absent', 'ambiguous'])(
    'an uncertain %s marker read-back never replays the write',
    async after => {
      const { upsertByMarker } = await load('adapter-kit')
      let writes = 0
      let reads = 0
      expect(() =>
        upsertByMarker({
          ...base,
          list: () => {
            reads++
            return reads === 1 || after === 'absent'
              ? []
              : [1, 2].map(id => ({ id, url: `comment/${id}`, body: '<!-- pair:601 -->\ntext' }))
          },
          create: () => {
            writes++
            throw new Error('host-transient: ECONNRESET')
          },
          update: () => {
            throw new Error('unexpected update')
          },
        }),
      ).toThrow(/host-transient/)
      expect(writes).toBe(1)
    },
  )
})

describe('US-601 AC1/AC4: GitHub adapter recovery', () => {
  it('retries a transient card read then returns its result', async () => {
    const calls = fakeGh((_a, n) => (n === 1 ? fail('HTTP 503') : ok('ok')))
    expect((await github()).readCard('601', { repo: 'foomakers/pair' })).toEqual({ body: 'ok' })
    expect(calls).toHaveLength(2)
  })

  it('repo discovery exhaustion stays transient instead of becoming missing configuration', async () => {
    fakeGh(() => fail('HTTP 503 Retry-After: 31'))
    const adapter = await github()
    expect(() => adapter.findCards({ search: '601' })).toThrow(/host-transient/)
  })

  it('repo lookup exhaustion does not classify a card link as foreign', async () => {
    fakeGh(() => fail('HTTP 503 Retry-After: 31'))
    const adapter = await github()
    expect(() => adapter.parseCardRef('https://github.com/foomakers/pair/issues/601')).toThrow(
      /host-transient/,
    )
  })

  it.each(['MERGED', 'OPEN', 'MOVED'])(
    'uncertain merge response reconciles a %s read-back without replay',
    async state => {
      const head = 'a'.repeat(40)
      const calls = fakeGh(args =>
        args.includes('PUT')
          ? fail('ECONNRESET')
          : ok(
              JSON.stringify({
                merged_at: state === 'OPEN' ? null : '2026-01-01T00:00:00Z',
                head: { sha: state === 'MOVED' ? 'b'.repeat(40) : head },
              }),
            ),
      )
      const adapter = await github()
      const merge = () => adapter.merge({ pr: 7, repo: 'foomakers/pair', headSha: head })
      if (state === 'MERGED') expect(merge()).toMatchObject({ merged: true })
      else expect(merge).toThrow(/host-transient/)
      const pull = 'repos/foomakers/pair/pulls/7'
      expect(calls.map(a => a.filter(x => x.startsWith('repos/')))).toEqual([
        [`${pull}/merge`],
        [pull],
      ])
    },
  )

  it('a permission GET retries and exhaustion never becomes no permission', async () => {
    const calls = fakeGh((_a, n) =>
      n < 2 ? fail('HTTP 503') : ok(JSON.stringify({ permission: 'write' })),
    )
    const adapter = await github()
    expect(adapter.readPermission({ repo: 'foomakers/pair', user: 'rucka' })).toBe('write')
    expect(calls).toHaveLength(2)

    vi.restoreAllMocks()
    const exhausted = fakeGh(() => fail('HTTP 503 Retry-After: 31'))
    expect(() => adapter.readPermission({ repo: 'foomakers/pair', user: 'rucka' })).toThrow(
      /host-transient.*1 attempts/,
    )
    expect(exhausted).toHaveLength(1)
  })
})
