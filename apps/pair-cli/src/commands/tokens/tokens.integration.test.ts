import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { spawn } from 'child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  closeSync,
  openSync,
  readFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { dirname, join, resolve } from 'path'
import { tokensCommandMetadata } from './metadata'
import { CLI_ENTRY } from '../../test-utils/cli-entry'

describe('tokens.acceptance.integration', () => {
  const CLI_CWD = resolve(__dirname, '../../..')
  const AREAS = [
    'templates',
    'adoption',
    'adr',
    'decision-log',
    'skills',
    'guidelines',
    'agent-context',
  ]

  // async, never spawnSync: a blocked worker cannot answer vitest's RPC ("Timeout calling onTaskUpdate")
  const run = (root: string, ...args: string[]) =>
    new Promise<{ code: number | null; out: string; err: string }>((done, fail) => {
      const c = spawn('node', [...CLI_ENTRY, 'tokens', '--root', root, ...args], {
        cwd: CLI_CWD,
        env: { ...process.env, NO_COLOR: '1' },
      })
      let out = ''
      let err = ''
      c.stdout.setEncoding('utf-8').on('data', d => (out += d))
      c.stderr.setEncoding('utf-8').on('data', d => (err += d))
      c.on('error', fail)
      c.on('close', code => done({ code, out, err }))
    })

  describe('pair-cli tokens (acceptance)', () => {
    // each case spawns a real CLI process: under the parallel gate the default 5s is too tight
    vi.setConfig({ testTimeout: 60_000 })
    let root: string
    const put = (rel: string, body: string) => {
      mkdirSync(dirname(join(root, rel)), { recursive: true })
      writeFileSync(join(root, rel), body)
    }

    beforeAll(() => {
      root = mkdtempSync(join(tmpdir(), 'tokens-acc-'))
      put('.pair/knowledge/guidelines/collaboration/templates/pr-template.md', 'one two three four')
      put('.pair/knowledge/guidelines/collaboration/templates/sub/x.md', 'a b')
      put('.pair/knowledge/guidelines/testing/README.md', 'g1 g2 g3')
      put('.pair/adoption/product/PRD.md', 'p1 p2 p3 p4 p5')
      put('.pair/adoption/tech/adr/adr-001.md', 'adr one two')
      put('.pair/adoption/decision-log/2026-01-01-x.md', 'dl one')
      put('.claude/skills/pair-x/SKILL.md', 's1 s2 s3 s4 s5 s6')
      put('.claude/skills/pair-x/notes.md', 'ignored by skills area')
      put('AGENTS.md', 'agents file here')
      put('CLAUDE.md', 'claude file')
    })
    afterAll(() => rmSync(root, { recursive: true, force: true }))

    const json = async (...extra: string[]): Promise<Report> => {
      const r = await run(root, '--json', ...extra)
      expect(r.code).toBe(0)
      return JSON.parse(r.out)
    }
    type Item = { path: string; words: number; tokens: number }
    type Area = { name: string; files: number; words: number; tokens: number; items: Item[] }
    type Report = { areas: Area[]; total: { files: number; words: number; tokens: number } }
    const area = (j: Report, n: string) => j.areas.find(a => a.name === n)!

    it('reports every area, in a fixed order, with files/words/tokens and a total', async () => {
      const j = await json()
      expect(j.areas.map((a: Area) => a.name)).toEqual(AREAS)
      expect(Object.keys(j.total).sort()).toEqual(['files', 'tokens', 'words'])
      expect(j.total.words).toBe(j.areas.reduce((s: number, a: Area) => s + a.words, 0))
    })

    it('counts words by whitespace and tokens as ceil(chars/4), per area and per file', async () => {
      const t = area(await json(), 'templates')
      expect(t.files).toBe(2)
      expect(t.words).toBe(6)
      const pr = t.items.find((i: Item) => i.path.endsWith('pr-template.md'))
      expect(pr).toEqual({
        path: '.pair/knowledge/guidelines/collaboration/templates/pr-template.md',
        words: 4,
        tokens: Math.ceil('one two three four'.length / 4),
      })
      expect(t.tokens).toBe(t.items.reduce((s: number, i: Item) => s + i.tokens, 0))
    })

    it('keeps areas disjoint: adr and decision-log are not adoption; templates are not guidelines', async () => {
      const j = await json()
      expect(area(j, 'adoption').files).toBe(1)
      expect(area(j, 'adr').files).toBe(1)
      expect(area(j, 'decision-log').files).toBe(1)
      expect(area(j, 'guidelines').files).toBe(1)
      expect(area(j, 'skills').files).toBe(1)
      expect(area(j, 'agent-context').files).toBe(2)
    })

    it('--area limits the report to that area', async () => {
      const j = await json('--area', 'adr')
      expect(j.areas.map((a: Area) => a.name)).toEqual(['adr'])
      expect(j.total.files).toBe(1)
    })

    it('an unknown area exits 1 and names the valid areas', async () => {
      const r = await run(root, '--area', 'nope')
      expect(r.code).toBe(1)
      for (const a of AREAS) expect(r.out + r.err).toContain(a)
    })

    it('an area with no files is reported with zeros, never an error', async () => {
      const empty = mkdtempSync(join(tmpdir(), 'tokens-empty-'))
      try {
        const r = await run(empty, '--json')
        expect(r.code).toBe(0)
        const j = JSON.parse(r.out)
        expect(j.areas).toHaveLength(AREAS.length)
        expect(j.total).toEqual({ files: 0, words: 0, tokens: 0 })
      } finally {
        rmSync(empty, { recursive: true, force: true })
      }
    })

    it('is deterministic and sorts items by path', async () => {
      const a = (await run(root, '--json')).out
      expect((await run(root, '--json')).out).toBe(a)
      const paths = area(JSON.parse(a), 'templates').items.map((i: Item) => i.path)
      expect(paths).toEqual([...paths].sort())
    })

    it('skips an unreadable .md entry with a warning on stderr and exits 0', async () => {
      mkdirSync(join(root, '.pair/knowledge/guidelines/collaboration/templates/bad.md'), {
        recursive: true,
      })
      const r = await run(root, '--json')
      expect(r.code).toBe(0)
      expect(r.err).toMatch(/bad\.md/)
      expect(area(JSON.parse(r.out), 'templates').files).toBe(2)
    })

    it('r1-g1-i1 --area + a baseline recorded by the CLI on the same corpus: total delta 0', async () => {
      const base = join(root, 'base.json')
      writeFileSync(base, (await run(root, '--json')).out)
      const j = JSON.parse((await run(root, '--json', '--area', 'skills', '--baseline', base)).out)
      expect(j.total.delta).toEqual({ words: 0, tokens: 0 })
    })

    it('r1-g1-i3 full run + a baseline recorded by the CLI with --area: no total delta', async () => {
      const base = join(root, 'skills-base.json')
      writeFileSync(base, (await run(root, '--json', '--area', 'skills')).out)
      const j = JSON.parse((await run(root, '--json', '--baseline', base)).out)
      expect(area(j, 'skills')).toMatchObject({ delta: { words: 0, tokens: 0 } })
      expect(j.total.delta).toBeUndefined()
    })

    it('r1-g1-i2 the help --baseline recipe: record with --json into a file, then --baseline that file', async () => {
      const example = tokensCommandMetadata.examples.find(e => e.includes('--baseline'))!
      expect(example).not.toContain('scripts/dev')
      const file = join(root, 'my-baseline.json')
      writeFileSync(file, (await run(root, '--json')).out)
      const r = await run(root, '--baseline', file)
      expect(r.code).toBe(0)
      expect(r.out).toContain('Δ')
    })

    it('--baseline is resolved against the current directory, not --root', async () => {
      writeFileSync(join(CLI_CWD, 'cwd-base.tmp.json'), (await run(root, '--json')).out)
      try {
        const r = await run(root, '--json', '--baseline', 'cwd-base.tmp.json')
        expect(r.code).toBe(0)
        expect(JSON.parse(r.out).total.delta).toEqual({ words: 0, tokens: 0 })
      } finally {
        rmSync(join(CLI_CWD, 'cwd-base.tmp.json'))
      }
    })

    it('prints a human report naming every area and the total when --json is absent', async () => {
      const r = await run(root)
      expect(r.code).toBe(0)
      for (const a of AREAS) expect(r.out).toContain(a)
      expect(r.out.toLowerCase()).toContain('total')
    })
  })
})

describe('tokens.pipe.integration', () => {
  // r1-6: `tokens --json` on a PIPE must not be cut at 64 KiB by main()'s process.exit().
  const CLI_CWD = resolve(__dirname, '../../..')
  const ARGS = [...CLI_ENTRY, 'tokens']
  const ENV = { ...process.env, NO_COLOR: '1' }
  const PIPE_CHUNK = 65536

  // async, never spawnSync: a blocked worker cannot answer vitest's RPC ("Timeout calling onTaskUpdate")
  /** stdout piped: the shape `tokens --json | jq` / `| tee` sees. */
  const piped = (...args: string[]) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((done, fail) => {
      const c = spawn('node', [...ARGS, ...args], { cwd: CLI_CWD, env: ENV })
      let stdout = ''
      let stderr = ''
      c.stdout.setEncoding('utf-8').on('data', d => (stdout += d))
      c.stderr.setEncoding('utf-8').on('data', d => (stderr += d))
      c.on('error', fail)
      c.on('close', status => done({ status, stdout, stderr }))
    })

  /** stdout redirected to a file descriptor: the shape `tokens --json > file` sees (the oracle). */
  const redirected = (file: string, args: string[], bin = 'node') =>
    new Promise<number | null>((done, fail) => {
      const fd = openSync(file, 'w')
      const c = spawn(bin, [...ARGS, ...args], {
        cwd: CLI_CWD,
        env: ENV,
        stdio: ['ignore', fd, 'pipe'],
      })
      // a spawn failure emits `error` then `close`: the fd is closed once, on `close`
      c.on('error', fail)
      c.on('close', status => (closeSync(fd), done(status)))
    })

  const fill = (root: string, count: number) => {
    const dir = join(root, '.pair/knowledge/guidelines/g')
    mkdirSync(dir, { recursive: true })
    for (let i = 1; i <= count; i++)
      writeFileSync(join(dir, `file-with-a-reasonably-long-name-${i}.md`), `word ${i}\n`)
  }

  describe('pair-cli tokens --json on a piped stdout (r1-6)', () => {
    vi.setConfig({ testTimeout: 60_000 })
    let big: string
    let small: string
    let oracle: string

    beforeAll(async () => {
      big = mkdtempSync(join(tmpdir(), 'tokens-pipe-big-'))
      small = mkdtempSync(join(tmpdir(), 'tokens-pipe-small-'))
      fill(big, 900) // > 64 KiB of JSON
      fill(small, 3) // well under one pipe chunk
      oracle = join(big, 'redirect.json')
    })

    // the oracle spawns a cold ts-node CLI (~2s idle, ~12s under 12 parallel spawns, measured): it runs in a
    // test (testTimeout 60s), never in a hook (hookTimeout 10s default) whose duration depends on machine load
    let oracleReady: Promise<void> | undefined
    const ensureOracle = () =>
      (oracleReady ??= redirected(oracle, ['--root', big, '--json']).then(s => expect(s).toBe(0)))

    afterAll(() => {
      rmSync(big, { recursive: true, force: true })
      rmSync(small, { recursive: true, force: true })
    })

    it('r2-g1-c1: the file-redirect oracle is complete JSON larger than one pipe chunk', async () => {
      await ensureOracle()
      const text = readFileSync(oracle, 'utf-8')
      expect(text.length).toBeGreaterThan(PIPE_CHUNK)
      expect(() => JSON.parse(text)).not.toThrow()
    })

    it('r2-g1-w1: piped output is byte-identical to the redirect oracle and parses', async () => {
      await ensureOracle()
      const r = await piped('--root', big, '--json')
      expect(r.status).toBe(0)
      expect(r.stdout.length).toBe(readFileSync(oracle, 'utf-8').length)
      expect(r.stdout).toBe(readFileSync(oracle, 'utf-8'))
      expect(() => JSON.parse(r.stdout)).not.toThrow()
    })

    it('r2-g1-w2: a baseline captured through a pipe is readable by --baseline', async () => {
      const file = join(big, 'piped-baseline.json')
      writeFileSync(file, (await piped('--root', big, '--json')).stdout)
      const r = await piped('--root', big, '--baseline', file)
      expect(r.stderr).not.toContain('cannot read baseline')
      expect(r.status).toBe(0)
    })

    it('r2-g1-c2: piped output under one pipe chunk is complete', async () => {
      const r = await piped('--root', small, '--json')
      expect(r.status).toBe(0)
      expect(r.stdout.length).toBeLessThan(PIPE_CHUNK)
      expect(JSON.parse(r.stdout).total.files).toBe(3)
    })

    it('r4-6: a spawn failure rejects once and closes the redirect fd once (no EBADF)', async () => {
      const file = join(small, 'missing-bin.json')
      await expect(redirected(file, [], 'pair-no-such-binary')).rejects.toMatchObject({
        code: 'ENOENT',
      })
      await new Promise(r => setTimeout(r, 50))
    })
  })
})
