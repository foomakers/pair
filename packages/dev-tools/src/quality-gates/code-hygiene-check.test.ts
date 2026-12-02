import { describe, it, expect, vi } from 'vitest'
import {
  PATTERNS,
  FILE_GLOBS,
  buildGitGrepCommand,
  parseGrepOutput,
  scanPattern,
  runHygieneCheck,
  type HygienePattern,
  quarantinedTitles,
} from './code-hygiene-check'
import { InMemoryFileSystemService } from '@pair/content-ops'
import { join } from 'path'

// Test fixtures below use synthetic marker names ("marker-one" etc.), not the real
// suppression strings (split in the module under test — @ts- + ignore, etc.) — this
// file is itself scanned by *.ts globs, so it must not contain the literal markers.

describe('buildGitGrepCommand', () => {
  it('scans all tracked files matching the supplied globs', () => {
    const cmd = buildGitGrepCommand('marker-one', ['*.ts', '*.tsx'])
    expect(cmd).toBe('git grep -n "marker-one" -- "*.ts" "*.tsx"')
  })
})

describe('parseGrepOutput', () => {
  it('parses one match per line into "  file:line" entries', () => {
    const out = 'src/a.ts:10:// marker-one\nsrc/b.ts:22:// marker-one reason\n'
    expect(parseGrepOutput(out)).toEqual(['  src/a.ts:10', '  src/b.ts:22'])
  })

  it('drops empty lines and trims trailing newline noise', () => {
    expect(parseGrepOutput('\n\n')).toEqual([])
  })
})

describe('scanPattern', () => {
  const pattern: HygienePattern = { label: 'marker-one', regex: 'marker-one' }

  it('returns formatted matches from the injected exec function', () => {
    const exec = vi.fn(() => 'src/a.ts:5:// marker-one\n')
    const matches = scanPattern(pattern, FILE_GLOBS, exec)
    expect(matches).toEqual(['  src/a.ts:5'])
    expect(exec).toHaveBeenCalledWith(buildGitGrepCommand(pattern.regex, FILE_GLOBS))
  })

  it('treats a thrown error (git grep exit 1, no matches) as the happy path — empty result', () => {
    const exec = vi.fn(() => {
      throw new Error('exit 1')
    })
    expect(scanPattern(pattern, FILE_GLOBS, exec)).toEqual([])
  })
})

describe('runHygieneCheck', () => {
  it.each(['eslint-', 'oxlint-'])('checks %s suppression markers', tool => {
    const marker = tool + 'disable'
    const { violations } = runHygieneCheck(PATTERNS, FILE_GLOBS, command => {
      return command.includes(marker) ? 'src/a.ts:5:// ' + marker : ''
    })
    expect(violations.get(marker)).toEqual(['  src/a.ts:5'])
  })

  it('aggregates violations across patterns and totals the match count', () => {
    const patterns: HygienePattern[] = [
      { label: 'marker-one', regex: 'marker-one' },
      { label: 'marker-two', regex: 'marker-two' },
      { label: 'marker-three', regex: 'marker-three' },
    ]
    const exec: (cmd: string) => string = cmd => {
      if (cmd.includes('marker-one')) return 'src/a.ts:1:x\nsrc/b.ts:2:x\n'
      if (cmd.includes('marker-two')) return 'src/c.ts:3:x\n'
      throw new Error('exit 1') // marker-three: no matches
    }
    const { violations, total } = runHygieneCheck(patterns, FILE_GLOBS, exec)
    expect(total).toBe(3)
    expect(violations.get('marker-one')).toEqual(['  src/a.ts:1', '  src/b.ts:2'])
    expect(violations.get('marker-two')).toEqual(['  src/c.ts:3'])
    expect(violations.has('marker-three')).toBe(false)
  })

  it('reports zero total when nothing matches', () => {
    const { violations, total } = runHygieneCheck(PATTERNS, FILE_GLOBS, () => {
      throw new Error('exit 1')
    })
    expect(total).toBe(0)
    expect(violations.size).toBe(0)
  })
})

describe('code-hygiene-check.quarantine', () => {
  const mem = new InMemoryFileSystemService({}, '/', '/')
  let n = 0

  const SKIP = 'it.' + 'skip'
  const hit = (title: string) => `a.test.ts:3:  ${SKIP}('${title}', () => {})`

  const rootWith = (quarantine: unknown): string => {
    const root = `/hyg-${n++}`
    mem.writeFileSync(
      join(root, 'docs/testing/test-policy.config.json'),
      JSON.stringify({ quarantine }),
    )
    return root
  }

  describe('quarantine exemption (US-613)', () => {
    it('takes the test title (last segment) of every quarantined id', () => {
      const root = rootWith([{ id: 'p/a.test.ts::suite > nested > flaky one' }])
      expect(quarantinedTitles(root, mem)).toEqual(['flaky one'])
    })
    it('no config, or a config without quarantine, exempts nothing', () => {
      expect(quarantinedTitles('/does-not-exist-hyg', mem)).toEqual([])
      expect(quarantinedTitles(rootWith(undefined), mem)).toEqual([])
    })
    it('drops the skip of a quarantined test and keeps any other', () => {
      const out = [hit('flaky one'), hit('someone forgot this')].join('\n')
      expect(parseGrepOutput(out, ['flaky one'])).toEqual(['  a.test.ts:3'])
      expect(parseGrepOutput(out)).toHaveLength(2)
    })
  })
})
