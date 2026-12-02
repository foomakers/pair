import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  readdirSync,
  symlinkSync,
  readlinkSync,
  lstatSync,
  realpathSync,
  rmSync,
  renameSync,
} from 'fs'
import { tmpdir } from 'os'
import { join, relative } from 'path'
import { fileSystemService, type FileSystemService } from '@pair/content-ops'
import { createTestFs } from '#test-utils/test-helpers'
import { doCopyAndUpdateLinks, buildCopyOptions, postCopyOps } from './operations'
import { writeDirAtomically, writeFileAtomically, recoverTarget } from './atomic-target'
import { rewriteSkillRefsInTarget, detectOrphanedSkillReferences } from './skill-refs'
import type { RegistryConfig } from './resolver'

const cwd = '/p'
const DEAD_PID = 2 ** 22 + 12345 // above any real pid_max default

describe('writeDirAtomically (AC1, AC2, AC3)', () => {
  it('a populate that fails midway leaves the live tree exactly as it was and no stage behind', async () => {
    const fs = createTestFs({}, { '/p/t/a.md': 'old-a', '/p/t/b.md': 'old-b' }, cwd)
    await expect(
      writeDirAtomically('/p/t', fs, async stage => {
        await fs.rm(`${stage}/a.md`)
        await fs.writeFile(`${stage}/new.md`, 'new')
        throw new Error('killed between cleanup and copy')
      }),
    ).rejects.toThrow('killed between cleanup and copy')
    expect(fs.getContent('/p/t/a.md')).toBe('old-a')
    expect(fs.getContent('/p/t/b.md')).toBe('old-b')
    expect(fs.getContent('/p/t/new.md')).toBeUndefined()
    expect((await fs.readdir('/p')).map(e => e.name).sort()).toEqual(['config.json', 't'])
  })

  it('observer between cleanup and re-copy sees the complete PRE state (never a hole)', async () => {
    const fs = createTestFs({}, { '/p/t/gone.md': 'g', '/p/t/keep.md': 'k' }, cwd)
    let seen: Record<string, string | undefined> = {}
    await writeDirAtomically('/p/t', fs, async stage => {
      await fs.rm(`${stage}/gone.md`) // the #421 cleanup
      seen = { gone: fs.getContent('/p/t/gone.md'), keep: fs.getContent('/p/t/keep.md') }
      await fs.writeFile(`${stage}/keep.md`, 'k2')
    })
    expect(seen).toEqual({ gone: 'g', keep: 'k' })
    expect(fs.getContent('/p/t/gone.md')).toBeUndefined()
    expect(fs.getContent('/p/t/keep.md')).toBe('k2')
  })

  it('stage is seeded from the live target, and leaves no stage or aside residue', async () => {
    const fs = createTestFs({}, { '/p/t/x/y.md': 'deep' }, cwd)
    await writeDirAtomically('/p/t', fs, async stage => {
      expect(fs.getContent(`${stage}/x/y.md`)).toBe('deep')
    })
    const names = (await fs.readdir('/p')).map(e => e.name)
    expect(names.filter(n => n.includes('.tmp-') || n.includes('.bak'))).toEqual([])
  })

  it('creates an absent target', async () => {
    const fs = createTestFs({}, {}, cwd)
    await writeDirAtomically('/p/new', fs, async stage => fs.writeFile(`${stage}/f.md`, '1'))
    expect(fs.getContent('/p/new/f.md')).toBe('1')
  })

  it('swap order: target set aside BEFORE the stage goes in; delete only afterwards', async () => {
    const fs = createTestFs({}, { '/p/t/a.md': 'old' }, cwd)
    const calls: string[] = []
    const rename = fs.rename.bind(fs)
    const rm = fs.rm.bind(fs)
    vi.spyOn(fs, 'rename').mockImplementation(async (a, b) => {
      calls.push(`rename ${a.replace('/p/', '')} -> ${b.replace('/p/', '')}`)
      return rename(a, b)
    })
    vi.spyOn(fs, 'rm').mockImplementation(async (p, o) => {
      calls.push(`rm ${p.replace('/p/', '')}`)
      return rm(p, o)
    })
    await writeDirAtomically('/p/t', fs, async stage => fs.writeFile(`${stage}/a.md`, 'new'))
    expect(calls[0]).toMatch(/^rename t -> t\.bak\.tmp-/)
    expect(calls[1]).toMatch(/^rename t\.tmp-.* -> t$/)
    expect(calls[2]).toMatch(/^rm t\.bak\.tmp-/)
  })

  it('a swap that cannot move the stage in puts the aside back (never neither tree)', async () => {
    const fs = createTestFs({}, { '/p/t/a.md': 'old' }, cwd)
    const rename = fs.rename.bind(fs)
    vi.spyOn(fs, 'rename').mockImplementation(async (a, b) => {
      if (a.includes('.tmp-') && !a.includes('.bak') && b === '/p/t') throw new Error('EPERM')
      return rename(a, b)
    })
    await expect(
      writeDirAtomically('/p/t', fs, async stage => fs.writeFile(`${stage}/a.md`, 'new')),
    ).rejects.toThrow('EPERM')
    expect(fs.getContent('/p/t/a.md')).toBe('old')
  })

  it('retries once when a concurrent run lands the target between aside and swap; later swap wins', async () => {
    const fs = createTestFs({}, { '/p/t/a.md': 'old' }, cwd)
    const rename = fs.rename.bind(fs)
    let raced = false
    vi.spyOn(fs, 'rename').mockImplementation(async (a, b) => {
      if (!raced && a.includes('.tmp-') && !a.includes('.bak') && b === '/p/t') {
        raced = true
        await fs.writeFile('/p/t/other.md', 'other run') // the other run's tree appears
        throw new Error('ENOTEMPTY')
      }
      return rename(a, b)
    })
    await writeDirAtomically('/p/t', fs, async stage => fs.writeFile(`${stage}/a.md`, 'mine'))
    expect(fs.getContent('/p/t/a.md')).toBe('mine')
    expect(fs.getContent('/p/t/other.md')).toBeUndefined()
  })

  it('two overlapping runs each leave one run end-to-end, never an interleaving', async () => {
    const fs = createTestFs({}, { '/p/t/old.md': 'old' }, cwd)
    const live = () => ({
      old: fs.getContent('/p/t/old.md'),
      one: fs.getContent('/p/t/one.md'),
      two: fs.getContent('/p/t/two.md'),
    })
    let release!: () => void
    const gate = new Promise<void>(r => (release = r))
    let suspended!: () => void
    const aSuspended = new Promise<void>(r => (suspended = r))
    // Run A writes its first file, then is suspended until run B has completed end-to-end.
    const runA = writeDirAtomically('/p/t', fs, async stage => {
      await fs.writeFile(`${stage}/one.md`, 'A')
      suspended()
      await gate
      await fs.writeFile(`${stage}/two.md`, 'A')
    })
    await aSuspended
    expect(live()).toEqual({ old: 'old', one: undefined, two: undefined })
    await writeDirAtomically('/p/t', fs, async stage => {
      await fs.writeFile(`${stage}/one.md`, 'B')
      await fs.writeFile(`${stage}/two.md`, 'B')
    })
    expect(live()).toEqual({ old: 'old', one: 'B', two: 'B' })
    release()
    await runA
    expect(live()).toEqual({ old: 'old', one: 'A', two: 'A' })
  })
})

describe('recoverTarget (AC2)', () => {
  it('sweeps a stage left by a dead process', async () => {
    const fs = createTestFs(
      {},
      { '/p/t/a.md': 'a', [`/p/t.tmp-${DEAD_PID}-0/half.md`]: 'half' },
      cwd,
    )
    await recoverTarget('/p/t', fs)
    expect(await fs.exists(`/p/t.tmp-${DEAD_PID}-0`)).toBe(false)
    expect(fs.getContent('/p/t/a.md')).toBe('a')
  })

  it('leaves a stage owned by a live process alone', async () => {
    const live = `/p/t.tmp-${process.pid}-zz/half.md`
    const fs = createTestFs({}, { '/p/t/a.md': 'a', [live]: 'half' }, cwd)
    await recoverTarget('/p/t', fs)
    expect(fs.getContent(live)).toBe('half')
  })

  it('restores a target left ABSENT by a swap that died, from its aside', async () => {
    const fs = createTestFs({}, { [`/p/t.bak.tmp-${DEAD_PID}-0/a.md`]: 'precious' }, cwd)
    await recoverTarget('/p/t', fs)
    expect(fs.getContent('/p/t/a.md')).toBe('precious')
    expect(await fs.exists(`/p/t.bak.tmp-${DEAD_PID}-0`)).toBe(false)
  })

  it('drops a dead aside when the target is present (only the delete was lost)', async () => {
    const fs = createTestFs(
      {},
      { '/p/t/a.md': 'new', [`/p/t.bak.tmp-${DEAD_PID}-0/a.md`]: 'old' },
      cwd,
    )
    await recoverTarget('/p/t', fs)
    expect(fs.getContent('/p/t/a.md')).toBe('new')
    expect(await fs.exists(`/p/t.bak.tmp-${DEAD_PID}-0`)).toBe(false)
  })

  it('writeDirAtomically recovers first, so the next run needs no manual cleanup', async () => {
    const fs = createTestFs({}, { [`/p/t.bak.tmp-${DEAD_PID}-0/a.md`]: 'precious' }, cwd)
    await writeDirAtomically('/p/t', fs, async stage => {
      expect(fs.getContent(`${stage}/a.md`)).toBe('precious')
    })
    expect(fs.getContent('/p/t/a.md')).toBe('precious')
  })
})

describe('writeFileAtomically (AC6)', () => {
  it('a reader sees the old whole file until the rename, never a truncation', async () => {
    const fs = createTestFs({}, { '/p/AGENTS.md': 'old whole' }, cwd)
    let during: string | undefined
    await writeFileAtomically('/p/AGENTS.md', fs, async tmp => {
      await fs.writeFile(tmp, 'new part')
      during = fs.getContent('/p/AGENTS.md')
    })
    expect(during).toBe('old whole')
    expect(fs.getContent('/p/AGENTS.md')).toBe('new part')
  })

  it('a failing producer leaves the file and no temp', async () => {
    const fs = createTestFs({}, { '/p/AGENTS.md': 'old' }, cwd)
    await expect(
      writeFileAtomically('/p/AGENTS.md', fs, async tmp => {
        await fs.writeFile(tmp, 'x')
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    expect(fs.getContent('/p/AGENTS.md')).toBe('old')
    expect((await fs.readdir('/p')).map(e => e.name).filter(n => n.includes('.tmp-'))).toEqual([])
  })
})

describe('registry write through doCopyAndUpdateLinks', () => {
  const mirror = {
    ...buildCopyOptions({
      source: 'src',
      behavior: 'mirror',
      include: [],
      flatten: false,
      targets: [],
    } as never),
  }

  it('AC3: cleanup + re-copy is invisible half-way — interruption leaves the pre-update tree', async () => {
    const fs = createTestFs(
      {},
      {
        '/dataset/src/keep.md': 'new',
        '/dataset/dst/keep.md': 'old',
        '/dataset/dst/dropped.md': 'dropped-by-dataset',
      },
      cwd,
    )
    const realRename = fs.rename.bind(fs)
    vi.spyOn(fs, 'rename').mockImplementation(async (a, b) => {
      if (a.includes('.tmp-') && !a.includes('.bak') && b === '/dataset/dst')
        throw new Error('killed at swap')
      return realRename(a, b)
    })
    await expect(
      doCopyAndUpdateLinks(fs, {
        source: 'src',
        target: 'dst',
        datasetRoot: '/dataset',
        options: mirror,
      }),
    ).rejects.toThrow('killed at swap')
    expect(fs.getContent('/dataset/dst/dropped.md')).toBe('dropped-by-dataset')
    expect(fs.getContent('/dataset/dst/keep.md')).toBe('old')
  })

  it('AC5: delete set unchanged — orphan under knowledge-like root goes; excluded + skip-owned survive', async () => {
    const fs = createTestFs(
      {},
      {
        '/dataset/src/agents/a.md': 'a',
        '/dataset/.github/agents/a.md': 'a',
        '/dataset/.github/agents/orphan.md': 'o',
        '/dataset/.github/workflows/ci.yml': 'ci',
      },
      cwd,
    )
    const gh = buildCopyOptions({
      source: 'src',
      behavior: 'mirror',
      include: ['/agents'],
      flatten: false,
      targets: [],
    } as never)
    await doCopyAndUpdateLinks(fs, {
      source: 'src',
      target: '.github',
      datasetRoot: '/dataset',
      options: gh,
    })
    expect(fs.getContent('/dataset/.github/workflows/ci.yml')).toBe('ci')
    expect(fs.getContent('/dataset/.github/agents/orphan.md')).toBeUndefined()
    expect(fs.getContent('/dataset/.github/agents/a.md')).toBe('a')
  })

  it('AC5: an excluded path under a mirror root survives; a non-excluded orphan is deleted', async () => {
    const fs = createTestFs(
      {},
      {
        '/dataset/src/a.md': 'a',
        '/dataset/dst/a.md': 'a',
        '/dataset/dst/keepme/x.md': 'adopter',
        '/dataset/dst/orphan.md': 'o',
      },
      cwd,
    )
    await doCopyAndUpdateLinks(fs, {
      source: 'src',
      target: 'dst',
      datasetRoot: '/dataset',
      options: { ...mirror, exclude: ['keepme'] },
    })
    expect(fs.getContent('/dataset/dst/keepme/x.md')).toBe('adopter')
    expect(fs.getContent('/dataset/dst/orphan.md')).toBeUndefined()
  })

  it('AC4: add registry is never staged or swapped', async () => {
    const fs = createTestFs(
      {},
      { '/dataset/src/new.md': 'n', '/dataset/dst/mine.md': 'adopter edit' },
      cwd,
    )
    const renameSpy = vi.spyOn(fs, 'rename')
    await doCopyAndUpdateLinks(fs, {
      source: 'src',
      target: 'dst',
      datasetRoot: '/dataset',
      options: { ...mirror, defaultBehavior: 'add' },
    })
    expect(renameSpy).not.toHaveBeenCalled()
    expect(fs.getContent('/dataset/dst/mine.md')).toBe('adopter edit')
    expect(fs.getContent('/dataset/dst/new.md')).toBe('n')
  })

  it('AC6: file targets are written by rename onto the final path', async () => {
    const fs = createTestFs(
      {},
      { '/dataset/AGENTS.md': 'new', '/dataset/out/AGENTS.md': 'old' },
      cwd,
    )
    const renameSpy = vi.spyOn(fs, 'rename')
    await doCopyAndUpdateLinks(fs, {
      source: 'AGENTS.md',
      target: 'out/AGENTS.md',
      datasetRoot: '/dataset',
      options: mirror,
    })
    expect(renameSpy).toHaveBeenCalledWith(
      expect.stringMatching(/AGENTS\.md\.tmp-/),
      '/dataset/out/AGENTS.md',
    )
    expect(fs.getContent('/dataset/out/AGENTS.md')).toBe('new')
  })

  it('AC6: marker strip and the copy-mode secondary also rename into place', async () => {
    const fs = createTestFs({}, { '/p/AGENTS.md': 'hello', '/p/CLAUDE.md': 'stale' }, cwd)
    const renameSpy = vi.spyOn(fs, 'rename')
    await postCopyOps({
      fs,
      registryConfig: {
        source: 'AGENTS.md',
        behavior: 'mirror',
        include: [],
        flatten: false,
        targets: [
          { path: 'AGENTS.md', mode: 'canonical' },
          { path: 'CLAUDE.md', mode: 'copy' },
        ],
      } as never,
      effectiveTarget: '/p/AGENTS.md',
      datasetPath: '/p/AGENTS.md',
      baseTarget: '/p',
    })
    const dests = renameSpy.mock.calls.map(c => c[1])
    expect(dests).toEqual(['/p/AGENTS.md', '/p/CLAUDE.md'])
    expect(fs.getContent('/p/CLAUDE.md')).toBe('hello')
  })
})

describe('flatten/prefix registry (skills) through the stage', () => {
  it('links are rewritten against the FINAL target path, never the stage name', async () => {
    const fs = createTestFs(
      {},
      {
        '/dataset/.skills/process/review/SKILL.md':
          '---\nname: review\n---\nSee [x](../setup/SKILL.md)',
        '/dataset/.skills/process/setup/SKILL.md': '---\nname: setup\n---\n# s',
        '/dataset/.claude/skills/pair-old/SKILL.md': 'stale',
      },
      cwd,
    )
    await doCopyAndUpdateLinks(fs, {
      source: '.skills',
      target: '.claude/skills',
      datasetRoot: '/dataset',
      options: buildCopyOptions({
        source: '.skills',
        behavior: 'mirror',
        include: [],
        flatten: true,
        prefix: 'pair',
        targets: [],
      } as never),
    })
    expect(fs.getContent('/dataset/.claude/skills/pair-process-review/SKILL.md')).toBeDefined()
    expect(fs.getContent('/dataset/.claude/skills/pair-old/SKILL.md')).toBeUndefined()
    for (const f of ['review', 'setup']) {
      expect(fs.getContent(`/dataset/.claude/skills/pair-process-${f}/SKILL.md`)).not.toContain(
        '.tmp-',
      )
    }
    expect((await fs.readdir('/dataset/.claude')).map(e => e.name)).toEqual(['skills'])
  })
})

describe('real filesystem (AC7)', () => {
  it('replacing the canonical skills dir keeps every symlink resolving, none turned real or dangling', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'pair-atomic-')))
    try {
      const canon = join(root, '.claude/skills')
      mkdirSync(canon, { recursive: true })
      writeFileSync(join(canon, 'old.md'), 'old')
      const links = ['.github', '.cursor', '.agent', '.agents', '.windsurf']
      for (const l of links) {
        mkdirSync(join(root, l), { recursive: true })
        symlinkSync('../.claude/skills', join(root, l, 'skills'), 'dir')
      }
      await writeDirAtomically(canon, fileSystemService, async stage => {
        rmSync(join(stage, 'old.md'))
        writeFileSync(join(stage, 'new.md'), 'new')
      })
      for (const l of links) {
        const p = join(root, l, 'skills')
        expect(lstatSync(p).isSymbolicLink()).toBe(true)
        expect(readlinkSync(p)).toBe('../.claude/skills')
        expect(readFileSync(join(p, 'new.md'), 'utf-8')).toBe('new')
        expect(existsSync(join(p, 'old.md'))).toBe(false)
      }
      expect(readdirSync(join(root, '.claude')).sort()).toEqual(['skills'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('a symlink INSIDE the swapped tree (.github/skills) is carried across as a symlink', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'pair-atomic-')))
    try {
      mkdirSync(join(root, '.claude/skills'), { recursive: true })
      mkdirSync(join(root, '.github/agents'), { recursive: true })
      symlinkSync('../.claude/skills', join(root, '.github/skills'), 'dir')
      await writeDirAtomically(join(root, '.github'), fileSystemService, async stage => {
        writeFileSync(join(stage, 'agents/new.md'), 'n')
      })
      expect(lstatSync(join(root, '.github/skills')).isSymbolicLink()).toBe(true)
      expect(readlinkSync(join(root, '.github/skills'))).toBe('../.claude/skills')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe.each(['darwin', 'linux'] as const)('platform %s', platform => {
  it('swaps a target in place and leaves no residue (platform-injected, POSIX rename semantics)', async () => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: platform })
    try {
      const fs = createTestFs({}, { '/p/t/a.md': 'old' }, cwd)
      await writeDirAtomically('/p/t', fs, async stage => fs.writeFile(`${stage}/a.md`, 'new'))
      expect(fs.getContent('/p/t/a.md')).toBe('new')
      const names = (await fs.readdir('/p')).map(e => e.name)
      expect(names.filter(n => n.includes('.tmp-') || n.includes('.bak'))).toEqual([])
    } finally {
      Object.defineProperty(process, 'platform', original)
    }
  })
})

describe('atomic-target-race.integration', () => {
  /**
   * US-134 review round 1, group r1-g1 (findings r0-1, r0-4). Real filesystem throughout: the
   * race rows need the real ENOENT a vanished directory raises, and the stage rows need the real
   * mkdir/symlink semantics (the in-memory double has neither EEXIST nor link-following mkdir).
   */

  const roots: string[] = []
  afterEach(() => {
    vi.restoreAllMocks()
    for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true })
  })

  function tmpRoot(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'pair-race-')))
    roots.push(root)
    return root
  }

  function seed(root: string, files: Record<string, string>): void {
    for (const [rel, content] of Object.entries(files)) {
      mkdirSync(join(root, rel, '..'), { recursive: true })
      writeFileSync(join(root, rel), content)
    }
  }

  /** Every regular file under `dir`, relative and sorted; symlinks listed as `<name>@`. */
  function listTree(dir: string): string[] {
    const out: string[] = []
    const walk = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name)
        if (e.isSymbolicLink()) out.push(`${relative(dir, p)}@`)
        else if (e.isDirectory()) walk(p)
        else out.push(relative(dir, p))
      }
    }
    walk(dir)
    return out.sort()
  }

  function residue(parent: string): string[] {
    return readdirSync(parent).filter(n => n.includes('.tmp-') || n.includes('.bak'))
  }

  const ASIDE = (target: string) => `${target}.bak.tmp-${process.pid}-race`

  /**
   * The other run's swap, as the real filesystem shows it to us: our target is renamed aside
   * (the read we are in fails with ENOENT), then the other run's stage lands at the target path.
   */
  function otherRunSwapsAround<T>(target: string, read: () => Promise<T>): Promise<T> {
    renameSync(target, ASIDE(target))
    return read().finally(() => {
      mkdirSync(target)
      writeFileSync(join(target, 'other.md'), 'other run')
      rmSync(ASIDE(target), { recursive: true, force: true })
    })
  }

  /** Wraps the real service; `hook` fires ONCE, on the first call of `method` for `path`. */
  function racingFs(
    method: 'readdir' | 'copy' | 'readlink' | 'exists' | 'readFile',
    path: string,
    target: string,
  ): FileSystemService {
    let fired = false
    const real = fileSystemService as unknown as Record<
      string,
      (...a: unknown[]) => Promise<unknown>
    >
    const wrapped = (...args: unknown[]): Promise<unknown> => {
      if (fired || args[0] !== path) return real[method]!(...args)
      fired = true
      if (method === 'exists') {
        return real[method]!(...args).then(r => {
          renameSync(target, ASIDE(target))
          return r
        })
      }
      return otherRunSwapsAround(target, () => real[method]!(...args))
    }
    return { ...fileSystemService, [method]: wrapped } as FileSystemService
  }

  const PRE = ['a.md', 'l@', 'x/y.md']
  const OTHER = ['other.md']

  function preTree(root: string): string {
    const target = join(root, 'k')
    seed(root, { 'k/a.md': 'pre', 'k/x/y.md': 'pre', 'elsewhere/e.md': 'e' })
    symlinkSync('../elsewhere', join(target, 'l'), 'dir')
    return target
  }

  const mine = (fs: FileSystemService) => async (stage: string) => {
    await fs.writeFile(join(stage, 'mine.md'), 'mine')
  }

  /** One run's tree end-to-end: ours on top of ONE consistent seed, never a mix of two. */
  function expectOneConsistentSeed(target: string): void {
    expect(readFileSync(join(target, 'mine.md'), 'utf-8')).toBe('mine')
    const seeded = listTree(target).filter(f => f !== 'mine.md')
    expect([PRE.join(','), OTHER.join(',')]).toContain(seeded.join(','))
  }

  describe('r0-1 seed: the target vanishes mid-seed (AC9: a lost race, never an abort)', () => {
    it('W-r01-seed-root: readdir of the target root hits ENOENT', async () => {
      const root = tmpRoot()
      const target = preTree(root)
      const fs = racingFs('readdir', target, target)
      await expect(writeDirAtomically(target, fs, mine(fs))).resolves.toBeUndefined()
      expectOneConsistentSeed(target)
      expect(residue(root)).toEqual([])
    })

    it('W-r01-seed-subtree: readdir of a nested subtree hits ENOENT after the root was listed', async () => {
      const root = tmpRoot()
      const target = preTree(root)
      const fs = racingFs('readdir', join(target, 'x'), target)
      await expect(writeDirAtomically(target, fs, mine(fs))).resolves.toBeUndefined()
      expectOneConsistentSeed(target)
      expect(residue(root)).toEqual([])
    })

    it('W-r01-seed-file: copying a seeded file hits ENOENT', async () => {
      const root = tmpRoot()
      const target = preTree(root)
      const fs = racingFs('copy', join(target, 'a.md'), target)
      await expect(writeDirAtomically(target, fs, mine(fs))).resolves.toBeUndefined()
      expectOneConsistentSeed(target)
      expect(residue(root)).toEqual([])
    })

    it('W-r01-seed-symlink: reading a seeded symlink hits ENOENT', async () => {
      const root = tmpRoot()
      const target = preTree(root)
      const fs = racingFs('readlink', join(target, 'l'), target)
      await expect(writeDirAtomically(target, fs, mine(fs))).resolves.toBeUndefined()
      expectOneConsistentSeed(target)
      expect(residue(root)).toEqual([])
    })

    it('C-r01-seed-stable: an undisturbed seed copies files, subtrees and links verbatim', async () => {
      const root = tmpRoot()
      const target = preTree(root)
      await writeDirAtomically(target, fileSystemService, mine(fileSystemService))
      expect(listTree(target)).toEqual([...PRE, 'mine.md'].sort())
      expect(lstatSync(join(target, 'l')).isSymbolicLink()).toBe(true)
      expect(residue(root)).toEqual([])
    })

    it('C-r01-seed-eacces: a seed error that is not a vanished target still aborts, live tree intact', async () => {
      const root = tmpRoot()
      const target = preTree(root)
      const fs = {
        ...fileSystemService,
        readdir: async (p: string) => {
          if (p === target) throw Object.assign(new Error(`EACCES: ${p}`), { code: 'EACCES' })
          return fileSystemService.readdir(p)
        },
      } as FileSystemService
      await expect(writeDirAtomically(target, fs, mine(fs))).rejects.toThrow('EACCES')
      expect(listTree(target)).toEqual(PRE)
      expect(residue(root)).toEqual([])
    })
  })

  describe('r0-1 interaction: two real runs, B swaps while A seeds', () => {
    it("I-r01-two-runs: A reads the target inside B's aside window; both runs complete, one run end-to-end", async () => {
      const root = tmpRoot()
      const target = join(root, 'k')
      seed(root, { 'k/one.md': 'pre', 'k/two.md': 'pre' })
      let asideTaken!: () => void
      const bInWindow = new Promise<void>(r => (asideTaken = r))
      let release!: () => void
      const released = new Promise<void>(r => (release = r))
      let bHeld = false
      let aFired = false
      let runB: Promise<void> = Promise.reject(new Error('run B never started'))
      runB.catch(() => undefined)
      const run = (fs: FileSystemService, tag: string) =>
        writeDirAtomically(target, fs, async stage => {
          await fs.writeFile(join(stage, 'one.md'), tag)
          await fs.writeFile(join(stage, 'two.md'), tag)
        })
      // B pauses ONCE, right after renaming the live target aside (the aside window).
      const fsB = {
        ...fileSystemService,
        rename: async (from: string, to: string) => {
          await fileSystemService.rename(from, to)
          if (!bHeld && from === target && to.includes('.bak.tmp-')) {
            bHeld = true
            asideTaken()
            await released
          }
        },
      } as FileSystemService
      // A's first read of the target starts B, waits for B's aside window, reads, releases B.
      const fsA = {
        ...fileSystemService,
        readdir: async (p: string) => {
          if (p !== target || aFired) return fileSystemService.readdir(p)
          aFired = true
          runB = run(fsB, 'B')
          runB.catch(() => undefined)
          await bInWindow
          try {
            return await fileSystemService.readdir(p)
          } finally {
            release()
          }
        },
      } as FileSystemService
      const [a] = await Promise.allSettled([run(fsA, 'A')])
      const [b] = await Promise.allSettled([runB])
      expect([a!.status, b!.status]).toEqual(['fulfilled', 'fulfilled'])
      const one = readFileSync(join(target, 'one.md'), 'utf-8')
      expect(['A', 'B']).toContain(one)
      expect(readFileSync(join(target, 'two.md'), 'utf-8')).toBe(one)
      expect(residue(root)).toEqual([])
    })
  })

  describe('r0-1 post-copy consumers: exists() then stat() on a target swapped away', () => {
    const knowledge = {
      source: 'k',
      behavior: 'mirror',
      include: [],
      flatten: false,
      targets: [{ path: 'k', mode: 'canonical' }],
    } as unknown as RegistryConfig

    it('W-r01-postcopy-stat: postCopyOps resolves when the target vanishes between exists and stat', async () => {
      const root = tmpRoot()
      const target = preTree(root)
      const fs = racingFs('exists', target, target)
      await expect(
        postCopyOps({
          fs,
          registryConfig: knowledge,
          effectiveTarget: target,
          datasetPath: join(root, 'src'),
          baseTarget: root,
        }),
      ).resolves.toBeUndefined()
    })

    it('C-r01-postcopy-absent: postCopyOps on an absent target resolves', async () => {
      const root = tmpRoot()
      await expect(
        postCopyOps({
          fs: fileSystemService,
          registryConfig: knowledge,
          effectiveTarget: join(root, 'k'),
          datasetPath: join(root, 'src'),
          baseTarget: root,
        }),
      ).resolves.toBeUndefined()
    })

    it('C-r01-postcopy-eacces: a stat error that is not a vanished target still rejects', async () => {
      const root = tmpRoot()
      const target = preTree(root)
      const fs = {
        ...fileSystemService,
        stat: async (p: string) => {
          if (p === target) throw Object.assign(new Error(`EACCES: ${p}`), { code: 'EACCES' })
          return fileSystemService.stat(p)
        },
      } as FileSystemService
      await expect(
        postCopyOps({
          fs,
          registryConfig: knowledge,
          effectiveTarget: target,
          datasetPath: join(root, 'src'),
          baseTarget: root,
        }),
      ).rejects.toThrow('EACCES')
    })

    const maps = { skillNameMap: new Map([['next', 'pair-next']]), skillLinkPathMap: new Map() }
    const noop = () => undefined

    it('W-r01-rewrite-stat: rewriteSkillRefsInTarget resolves when the target vanishes between exists and stat', async () => {
      const root = tmpRoot()
      const target = preTree(root)
      const fs = racingFs('exists', target, target)
      await expect(rewriteSkillRefsInTarget(fs, target, maps, noop)).resolves.toBeUndefined()
    })

    it('W-r01-rewrite-walk: rewriteSkillRefsInTarget resolves when the target vanishes mid-walk', async () => {
      const root = tmpRoot()
      const target = preTree(root)
      const fs = racingFs('readdir', target, target)
      await expect(rewriteSkillRefsInTarget(fs, target, maps, noop)).resolves.toBeUndefined()
    })

    it('W-r01-rewrite-read: rewriteSkillRefsInTarget resolves when a listed file vanishes before its read', async () => {
      const root = tmpRoot()
      const target = preTree(root)
      const fs = racingFs('readFile', join(target, 'a.md'), target)
      await expect(rewriteSkillRefsInTarget(fs, target, maps, noop)).resolves.toBeUndefined()
    })

    it('C-r01-rewrite-stable: an undisturbed target is rewritten', async () => {
      const root = tmpRoot()
      seed(root, { 'k/a.md': 'Run /next to start.' })
      await rewriteSkillRefsInTarget(fileSystemService, join(root, 'k'), maps, noop)
      expect(readFileSync(join(root, 'k/a.md'), 'utf-8')).toBe('Run /pair-next to start.')
    })

    it('W-r01-detect-stat: detectOrphanedSkillReferences resolves when the target vanishes between exists and stat', async () => {
      const root = tmpRoot()
      const target = preTree(root)
      const fs = racingFs('exists', target, target)
      await expect(
        detectOrphanedSkillReferences({ fs, baseTarget: root, pushLog: noop }, { knowledge }, [
          'pair-old',
        ]),
      ).resolves.toBeUndefined()
    })
  })

  /**
   * r0-4: the stage must be created exclusively and never through a symlink. The stage name is
   * `<target>.tmp-<pid>-<counter>`; a fresh module instance starts the counter at 0, so the
   * planted leftover is EXACTLY the name this run picks first. Its pid is ours, so the sweep
   * (which spares live pids) leaves it in place — the reused-pid crash case.
   */
  async function freshAtomicTarget(): Promise<typeof import('#registry/atomic-target')> {
    vi.resetModules()
    return await import('#registry/atomic-target')
  }

  describe('r0-4 stage exclusivity (story risk table: exclusive stage, never followed through a symlink)', () => {
    it('W-r04-stale-dir: a leftover directory at the chosen stage name never leaks into the target', async () => {
      const root = tmpRoot()
      seed(root, { 't/a.md': 'a', [`t.tmp-${process.pid}-0/stale.md`]: 'from a crashed run' })
      const { writeDirAtomically: write } = await freshAtomicTarget()
      await write(join(root, 't'), fileSystemService, mine(fileSystemService))
      expect(listTree(join(root, 't'))).toEqual(['a.md', 'mine.md'])
    })

    it('W-r04-symlink-dir: a symlink at the chosen stage name is never followed nor swapped in', async () => {
      const root = tmpRoot()
      seed(root, { 't/a.md': 'a', 'outside/keep.md': 'outside' })
      symlinkSync(join(root, 'outside'), join(root, `t.tmp-${process.pid}-0`), 'dir')
      const { writeDirAtomically: write } = await freshAtomicTarget()
      await write(join(root, 't'), fileSystemService, mine(fileSystemService))
      expect(lstatSync(join(root, 't')).isSymbolicLink()).toBe(false)
      expect(listTree(join(root, 't'))).toEqual(['a.md', 'mine.md'])
      expect(listTree(join(root, 'outside'))).toEqual(['keep.md'])
    })

    it('W-r04-symlink-file: a symlink at the chosen temp name of a file target is never written through', async () => {
      const root = tmpRoot()
      seed(root, { 'AGENTS.md': 'old', 'outside.md': 'outside' })
      symlinkSync(join(root, 'outside.md'), join(root, `AGENTS.md.tmp-${process.pid}-0`))
      const { writeFileAtomically: writeFile } = await freshAtomicTarget()
      await writeFile(join(root, 'AGENTS.md'), fileSystemService, tmp =>
        fileSystemService.writeFile(tmp, 'new'),
      )
      expect(lstatSync(join(root, 'AGENTS.md')).isSymbolicLink()).toBe(false)
      expect(readFileSync(join(root, 'AGENTS.md'), 'utf-8')).toBe('new')
      expect(readFileSync(join(root, 'outside.md'), 'utf-8')).toBe('outside')
    })

    it("C-r04-stale-file: a leftover regular file at a file target's temp name is overwritten whole", async () => {
      const root = tmpRoot()
      seed(root, { 'AGENTS.md': 'old', [`AGENTS.md.tmp-${process.pid}-0`]: 'stale longer content' })
      const { writeFileAtomically: writeFile } = await freshAtomicTarget()
      await writeFile(join(root, 'AGENTS.md'), fileSystemService, tmp =>
        fileSystemService.writeFile(tmp, 'new'),
      )
      expect(readFileSync(join(root, 'AGENTS.md'), 'utf-8')).toBe('new')
    })

    it('C-r04-live-other: a live concurrent stage under another name is left alone and never merged', async () => {
      const root = tmpRoot()
      seed(root, { 't/a.md': 'a', [`t.tmp-${process.pid}-zz/half.md`]: 'in flight' })
      const { writeDirAtomically: write } = await freshAtomicTarget()
      await write(join(root, 't'), fileSystemService, mine(fileSystemService))
      expect(listTree(join(root, 't'))).toEqual(['a.md', 'mine.md'])
      expect(existsSync(join(root, `t.tmp-${process.pid}-zz/half.md`))).toBe(true)
    })

    it("C-r04-dead-stale: a dead process's leftover stage is swept before the run", async () => {
      const root = tmpRoot()
      const dead = 2 ** 22 + 12345
      seed(root, { 't/a.md': 'a', [`t.tmp-${dead}-0/stale.md`]: 'from a crashed run' })
      const { writeDirAtomically: write } = await freshAtomicTarget()
      await write(join(root, 't'), fileSystemService, mine(fileSystemService))
      expect(listTree(join(root, 't'))).toEqual(['a.md', 'mine.md'])
      expect(residue(root)).toEqual([])
    })
  })
})
