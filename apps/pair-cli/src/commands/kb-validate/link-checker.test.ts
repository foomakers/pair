import { describe, it, expect, beforeEach, vi, beforeAll, afterAll } from 'vitest'
import type { FileSystemService } from '@pair/content-ops'
import { InMemoryFileSystemService } from '@pair/content-ops/test-utils/in-memory-fs'
import { MockHttpClientService } from '@pair/content-ops'
import { validateLinks } from './link-checker'
import type { ClientRequest, IncomingMessage } from 'node:http'

// Helper to create a mock HTTP response
function createMockResponse(statusCode: number): IncomingMessage {
  return {
    statusCode,
    headers: {},
  } as IncomingMessage
}

// Models an unreachable host explicitly: the request emits a network error (no 2s timeout wait).
function failRequestsWithNetworkError(client: MockHttpClientService): void {
  vi.spyOn(client, 'request').mockImplementation(() => {
    const req = {
      on: (event: string, handler: (err: Error) => void) => {
        if (event === 'error') setImmediate(() => handler(new Error('ENOTFOUND')))
        return req
      },
      end: () => undefined,
    } as unknown as ClientRequest
    return req
  })
}

describe('validateLinks', () => {
  let fs: FileSystemService
  let httpClient: MockHttpClientService

  beforeEach(() => {
    fs = new InMemoryFileSystemService({}, '/kb', '/kb')
    httpClient = new MockHttpClientService()
  })

  describe('external links', () => {
    it('should validate external links in strict mode', async () => {
      fs.writeFile('/kb/README.md', '[Link](https://example.com)')
      httpClient.setRequestResponses([createMockResponse(200)])

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/README.md'],
        fs,
        httpClient,
        strict: true,
      })

      expect(results[0]?.valid).toBe(true)
      expect(results[0]?.warnings).toHaveLength(0)
    })

    it('should warn about unreachable external links in strict mode', async () => {
      failRequestsWithNetworkError(httpClient)
      fs.writeFile('/kb/README.md', '[Link](https://unreachable.example.com)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/README.md'],
        fs,
        httpClient,
        strict: true,
      })

      expect(results[0]?.valid).toBe(true) // External link warnings don't fail validation
      expect(results[0]?.warnings).toHaveLength(1)
      expect(results[0]?.warnings[0]).toContain('Unreachable external link')
      expect(results[0]?.warnings[0]).toContain('https://unreachable.example.com')
    })
  })

  describe('non-http URI schemes', () => {
    // A scheme other than http/https is not a filesystem path: joining it onto the
    // source directory and stat-ing it reports a link that is not broken as broken,
    // and (since the smoke suite link-validates the shipped dataset in CI) the first
    // `mailto:` in the KB would redden a green pre-merge run.
    it.each([['mailto:', '[Mail](mailto:a@b.c)']])(
      '%s is not validated as an internal path',
      async (_name, markdown) => {
        fs.writeFile('/kb/README.md', markdown)

        const { results } = await validateLinks({
          baseDir: '/kb',
          files: ['/kb/README.md'],
          fs,
        })

        expect(results[0]?.valid).toBe(true)
        expect(results[0]?.errors).toHaveLength(0)
        expect(results[0]?.warnings).toHaveLength(0)
      },
    )
  })

  describe('link destinations (CommonMark title / angle brackets)', () => {
    // `[a](./b.md "Title")` is valid CommonMark: the destination is `./b.md` and
    // `"Title"` is a title. Capturing the whole parenthesised run stats a path that
    // can never exist, so a perfectly valid link is reported broken (absorbed from
    // the closed #452 into story #188).
    it.each([
      ['single-quoted title', "[Doc](./other.md 'The Other')"],
      ['padded destination', '[Doc](  ./other.md   "The Other"  )'],
      ['angle-bracket destination', '[Doc](<./other.md>)'],
    ])('%s: an EXISTING target validates clean', async (_name, markdown) => {
      fs.writeFile('/kb/README.md', markdown)
      fs.writeFile('/kb/other.md', '# Other')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/README.md'],
        fs,
      })

      expect(results[0]?.valid).toBe(true)
      expect(results[0]?.errors).toEqual([])
      expect(results[0]?.warnings).toEqual([])
    })
  })

  describe('protocol-relative URLs', () => {
    // `//cdn.example.com/logo.png` is an external URL inheriting the page scheme.
    // `isAbsolute('//…')` is true, so it used to be joined onto the KB root and
    // stat-ed: the first such link committed to the shipped dataset would redden a
    // green pre-merge CI run (the smoke suite link-validates it for real).
    it('is treated as external — neither error nor warning', async () => {
      fs.writeFile('/kb/README.md', '[Logo](//cdn.example.com/logo.png)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/README.md'],
        fs,
      })

      expect(results[0]?.valid).toBe(true)
      expect(results[0]?.errors).toEqual([])
      expect(results[0]?.warnings).toEqual([])
    })
  })

  describe('fenced code blocks', () => {
    it('should ignore links inside fenced code blocks (CP311 false positives)', async () => {
      const content = [
        'Real [link](./valid.md) here.',
        '',
        '```javascript',
        'window.webVitals[`on${metric}`](data => {',
        '  this.recordMetric({ value: data.value })',
        '})',
        '```',
        '',
        '```markdown',
        '[Core Data Pipeline](01-initiatives/2025/core-data-pipeline.md)',
        '```',
        '',
        '```javascript',
        '/req\\.user\\.role\\s*[!=]=?\\s*[\'"](admin|root)[\'"]/g,',
        '```',
      ].join('\n')

      fs.writeFile('/kb/README.md', content)
      fs.writeFile('/kb/valid.md', '# Valid')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/README.md'],
        fs,
      })

      expect(results[0]?.valid).toBe(true)
      expect(results[0]?.errors).toHaveLength(0)
    })
  })

  /**
   * US-188 — optional link patterns. A KB validated in isolation links into a
   * codebase that may not be checked out next to it; a pattern-matched MISSING
   * target is a warning, everything else keeps failing.
   */
  describe('optional link patterns (US-188)', () => {
    it('AC-1: downgrades a pattern-matched missing target to a labelled warning', async () => {
      fs.writeFile('/kb/.pair/knowledge/guide.md', '[Code](../../apps/website/page.tsx)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/.pair/knowledge/guide.md'],
        fs,
        optionalLinkPatterns: ['../../apps/**'],
      })

      expect(results[0]?.valid).toBe(true)
      expect(results[0]?.errors).toHaveLength(0)
      expect(results[0]?.warnings).toHaveLength(1)
      expect(results[0]?.warnings[0]).toContain('optional link (pattern-matched)')
      expect(results[0]?.warnings[0]).toContain('../../apps/website/page.tsx')
    })

    it('AC-1: matches on the path resolved relative to the KB root, not only the written link', async () => {
      fs.writeFile('/kb/.pair/knowledge/guide.md', '[Code](../../apps/website/page.tsx)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/.pair/knowledge/guide.md'],
        fs,
        // '/kb/.pair/knowledge/../../apps/**' → 'apps/**' relative to baseDir
        optionalLinkPatterns: ['apps/**'],
      })

      expect(results[0]?.valid).toBe(true)
      expect(results[0]?.warnings).toHaveLength(1)
    })

    it('AC-3: a missing target matching NO pattern stays an error', async () => {
      fs.writeFile('/kb/README.md', '[Link](./missing.md)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/README.md'],
        fs,
        optionalLinkPatterns: ['../../apps/**'],
      })

      expect(results[0]?.valid).toBe(false)
      expect(results[0]?.errors).toHaveLength(1)
      expect(results[0]?.errors[0]).toContain('Broken internal link')
      expect(results[0]?.warnings).toHaveLength(0)
    })

    it('AC-4: --strict overrides the optional treatment (error, not warning)', async () => {
      fs.writeFile('/kb/.pair/knowledge/guide.md', '[Code](../../apps/website/page.tsx)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/.pair/knowledge/guide.md'],
        fs,
        httpClient,
        strict: true,
        optionalLinkPatterns: ['../../apps/**'],
      })

      expect(results[0]?.valid).toBe(false)
      expect(results[0]?.errors).toHaveLength(1)
      expect(results[0]?.errors[0]).toContain('Broken internal link')
      expect(results[0]?.warnings).toHaveLength(0)
    })

    it('AC-4: --strict overrides even without an httpClient', async () => {
      fs.writeFile('/kb/.pair/knowledge/guide.md', '[Code](../../apps/website/page.tsx)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/.pair/knowledge/guide.md'],
        fs,
        strict: true,
        optionalLinkPatterns: ['../../apps/**'],
      })

      expect(results[0]?.valid).toBe(false)
      expect(results[0]?.errors).toHaveLength(1)
    })

    // Edge case: "Invalid glob syntax — CLI warns about malformed patterns and skips
    // them (does not crash the run)". Table-driven: the contract is that NOTHING a
    // config file can contain aborts validation, not that two known shapes are handled.
    describe.each([
      ['unterminated character class', 'apps/[ab'],
      ['range out of order', 'docs/[z-a].md'],
      ['blank pattern (module API only: the CLI and config paths drop blanks first)', '   '],
    ])('malformed pattern (%s)', (_label, malformed) => {
      it('completes the run, skips the pattern, and keeps the valid ones working', async () => {
        fs.writeFile('/kb/.pair/knowledge/guide.md', '[Code](../../apps/x.ts)')

        const { results, diagnostics } = await validateLinks({
          baseDir: '/kb',
          files: ['/kb/.pair/knowledge/guide.md'],
          fs,
          optionalLinkPatterns: [malformed, 'apps/**'],
        })

        expect(results).toHaveLength(1)
        expect(results[0]?.valid).toBe(true)
        expect(results[0]?.warnings).toHaveLength(1)
        expect(diagnostics).toEqual([`Invalid optional link pattern '${malformed}', ignoring`])
      })

      it('is still reported in --strict mode, where CI runs', async () => {
        fs.writeFile('/kb/README.md', '[Link](./missing.md)')

        const { results, diagnostics } = await validateLinks({
          baseDir: '/kb',
          files: ['/kb/README.md'],
          fs,
          strict: true,
          optionalLinkPatterns: [malformed],
        })

        expect(results[0]?.valid).toBe(false)
        expect(diagnostics).toEqual([`Invalid optional link pattern '${malformed}', ignoring`])
      })
    })

    it('reports no diagnostics when every pattern compiles', async () => {
      fs.writeFile('/kb/.pair/knowledge/guide.md', '[Code](../../apps/x.ts)')

      const { diagnostics } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/.pair/knowledge/guide.md'],
        fs,
        optionalLinkPatterns: ['apps/**'],
      })

      expect(diagnostics).toEqual([])
    })

    it('AC-5: a pattern-matched target that EXISTS is simply valid — no warning', async () => {
      fs.writeFile('/kb/.pair/knowledge/guide.md', '[Code](../../apps/website/page.tsx)')
      fs.writeFile('/kb/apps/website/page.tsx', 'export default null')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/.pair/knowledge/guide.md'],
        fs,
        optionalLinkPatterns: ['apps/**'],
      })

      expect(results[0]?.valid).toBe(true)
      expect(results[0]?.errors).toHaveLength(0)
      expect(results[0]?.warnings).toHaveLength(0)
    })

    it('AC-6: no patterns at all keeps every missing link an error', async () => {
      fs.writeFile('/kb/.pair/knowledge/guide.md', '[Code](../../apps/website/page.tsx)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/.pair/knowledge/guide.md'],
        fs,
      })

      expect(results[0]?.valid).toBe(false)
      expect(results[0]?.errors).toHaveLength(1)
    })

    it('AC-6: an empty pattern list is identical to no patterns', async () => {
      fs.writeFile('/kb/README.md', '[Link](./missing.md)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/README.md'],
        fs,
        optionalLinkPatterns: [],
      })

      expect(results[0]?.valid).toBe(false)
      expect(results[0]?.errors).toHaveLength(1)
    })

    it('matches only the intended pattern when several are configured', async () => {
      fs.writeFile('/kb/.pair/knowledge/guide.md', '[Code](../../apps/x.ts)\n[Gone](./missing.md)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/.pair/knowledge/guide.md'],
        fs,
        optionalLinkPatterns: ['apps/**', 'packages/**'],
      })

      expect(results[0]?.errors).toHaveLength(1)
      expect(results[0]?.errors[0]).toContain('./missing.md')
      expect(results[0]?.warnings).toHaveLength(1)
      expect(results[0]?.warnings[0]).toContain('../../apps/x.ts')
    })

    it('emits ONE warning when several patterns match the same link', async () => {
      fs.writeFile('/kb/.pair/knowledge/guide.md', '[Code](../../apps/x.ts)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/.pair/knowledge/guide.md'],
        fs,
        optionalLinkPatterns: ['apps/**', 'apps/x.ts', '../../apps/**'],
      })

      expect(results[0]?.warnings).toHaveLength(1)
    })

    it('never applies to anchor-only or external links', async () => {
      fs.writeFile(
        '/kb/.pair/knowledge/guide.md',
        '[Anchor](#section)\n[External](https://apps.example.com/x)',
      )

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/.pair/knowledge/guide.md'],
        fs,
        optionalLinkPatterns: ['**'],
      })

      expect(results[0]?.valid).toBe(true)
      expect(results[0]?.warnings).toHaveLength(0)
    })

    it('AC-3: an IN-KB broken link is NOT silenced by a pattern its written form starts with', async () => {
      // `apps/x.md` from `.pair/knowledge/` resolves INSIDE the KB
      // (`.pair/knowledge/apps/x.md`), so the KB-root-relative rule `apps/**` does
      // not describe it: the written form is only a candidate when it escapes the
      // source directory (`../`). A broken internal link must stay an error.
      fs.writeFile('/kb/.pair/knowledge/guide.md', '[Code](apps/x.md)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/.pair/knowledge/guide.md'],
        fs,
        optionalLinkPatterns: ['apps/**'],
      })

      expect(results[0]?.valid).toBe(false)
      expect(results[0]?.errors).toHaveLength(1)
      expect(results[0]?.errors[0]).toContain('Broken internal link: apps/x.md')
      expect(results[0]?.warnings).toHaveLength(0)
    })

    it('AC-3: the same in-KB link written `./apps/x.md` is not silenced either', async () => {
      fs.writeFile('/kb/.pair/knowledge/guide.md', '[Code](./apps/x.md)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/.pair/knowledge/guide.md'],
        fs,
        optionalLinkPatterns: ['apps/**'],
      })

      expect(results[0]?.valid).toBe(false)
      expect(results[0]?.errors).toHaveLength(1)
    })

    it('matches the written form of an in-KB link only where it IS the resolved form', async () => {
      // Same `apps/x.md` written from the KB ROOT: written and resolved forms
      // coincide, so the KB-root-relative pattern legitimately applies.
      fs.writeFile('/kb/guide.md', '[Code](apps/x.md)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/guide.md'],
        fs,
        optionalLinkPatterns: ['apps/**'],
      })

      expect(results[0]?.valid).toBe(true)
      expect(results[0]?.warnings).toHaveLength(1)
    })

    it('AC-3: `../../apps/**` does not silence a DEEPER source whose climb lands back in the KB', async () => {
      // `../../apps/y.md` from `.pair/knowledge/a/b/` resolves to
      // `.pair/knowledge/apps/y.md` — INSIDE the KB, and a path that will never
      // exist even with the codebase checked out (the classic moved-file break).
      // The written form is a candidate only when its `../` climb reaches the KB
      // root, so neither the written nor the resolved rule applies here.
      fs.writeFile('/kb/.pair/knowledge/a/b/guide.md', '[Code](../../apps/y.md)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/.pair/knowledge/a/b/guide.md'],
        fs,
        optionalLinkPatterns: ['../../apps/**', 'apps/**'],
      })

      expect(results[0]?.valid).toBe(false)
      expect(results[0]?.errors).toHaveLength(1)
      expect(results[0]?.errors[0]).toContain('Broken internal link: ../../apps/y.md')
      expect(results[0]?.warnings).toHaveLength(0)
    })

    it('AC-3: `../apps/**` does not silence a one-level climb landing back in the KB', async () => {
      // `../apps/y.md` from `.pair/knowledge/a/` resolves to
      // `.pair/knowledge/apps/y.md`, still inside the KB.
      fs.writeFile('/kb/.pair/knowledge/a/guide.md', '[Code](../apps/y.md)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/.pair/knowledge/a/guide.md'],
        fs,
        optionalLinkPatterns: ['../apps/**', 'apps/**'],
      })

      expect(results[0]?.valid).toBe(false)
      expect(results[0]?.errors).toHaveLength(1)
      expect(results[0]?.warnings).toHaveLength(0)
    })

    it('matches the written form at any depth when the climb reaches the KB root', async () => {
      // Same rule `../../apps/**`, deeper source, CORRECT depth: three climbs
      // from `.pair/knowledge/a/` reach the KB root, so the written form is a
      // genuine spelling of `apps/y.md` and the rule applies.
      fs.writeFile('/kb/.pair/knowledge/a/guide.md', '[Code](../../../apps/y.md)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/.pair/knowledge/a/guide.md'],
        fs,
        // Matches the written form only — the resolved form is `apps/y.md`.
        optionalLinkPatterns: ['../../../apps/**'],
      })

      expect(results[0]?.valid).toBe(true)
      expect(results[0]?.warnings).toHaveLength(1)
      expect(results[0]?.warnings[0]).toContain('../../../apps/y.md')
    })

    it('matches the written form when the target leaves the KB tree entirely', async () => {
      // Resolves to `/apps/y.md`, i.e. `../apps/y.md` from the KB root: the
      // resolved form escapes the KB, so the written form stays a candidate.
      fs.writeFile('/kb/.pair/knowledge/guide.md', '[Code](../../../apps/y.md)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/.pair/knowledge/guide.md'],
        fs,
        optionalLinkPatterns: ['../../../apps/**'],
      })

      expect(results[0]?.valid).toBe(true)
      expect(results[0]?.warnings).toHaveLength(1)
    })

    // The win32 shape of this same rule (backslash-separated resolved forms)
    // is covered through `validateLinks` in `link-checker.win32.test.ts`, which
    // mocks `path` to its win32 flavour for the whole file.

    it('applies to absolute internal links too (resolved from the KB root)', async () => {
      fs.writeFile('/kb/docs/guide.md', '[Code](/apps/website/page.tsx)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/docs/guide.md'],
        fs,
        optionalLinkPatterns: ['apps/**'],
      })

      expect(results[0]?.valid).toBe(true)
      expect(results[0]?.warnings).toHaveLength(1)
    })

    it('accepts the pattern spelled with a leading `/`, like the link itself', async () => {
      // Candidates are KB-root-anchored, so `/apps/**` is the same rule as
      // `apps/**` — it used to compile into a matcher that matched nothing,
      // silently, leaving the link an ERROR with no hint the pattern was inert.
      fs.writeFile('/kb/docs/guide.md', '[Code](/apps/website/page.tsx)')

      const { results } = await validateLinks({
        baseDir: '/kb',
        files: ['/kb/docs/guide.md'],
        fs,
        optionalLinkPatterns: ['/apps/**'],
      })

      expect(results[0]?.valid).toBe(true)
      expect(results[0]?.warnings).toHaveLength(1)
    })
  })
})

describe('link-checker.win32', () => {
  /**
   * Optional link patterns (US-188) on Windows, through the public `validateLinks`
   * API. `path.win32.relative()` returns backslash-separated paths, so the written
   * form of a link and its resolved form only compare after both are normalized —
   * a regression that made every story example pattern (`../../apps/**`) match
   * nothing on Windows while POSIX stayed green.
   *
   * `path` is mocked to its win32 flavour for the whole file (that is why this
   * lives in its own file): `dirname`/`join`/`relative` are platform-bound, so
   * there is no other way to exercise the Windows shape from a POSIX runner.
   */

  describe('validateLinks - optional link patterns on win32 paths', () => {
    let validateLinks: (typeof import('./link-checker'))['validateLinks']
    beforeAll(async () => {
      vi.resetModules()
      vi.doMock('path', async () => {
        const actual = await vi.importActual<typeof import('path')>('path')
        return { ...actual.win32, default: actual.win32 }
      })
      ;({ validateLinks } = await import('./link-checker.js'))
    })
    afterAll(() => {
      vi.doUnmock('path')
      vi.resetModules()
    })

    const kb = 'C:\\kb'
    let fs: InMemoryFileSystemService

    beforeEach(() => {
      fs = new InMemoryFileSystemService({}, kb, kb)
    })

    it('matches the written form when the climb lands on the KB root', async () => {
      // `../../apps/website/page.tsx` from `.pair\knowledge\` resolves to
      // `apps\website\page.tsx` (backslashes, win32) — the same target the written
      // form spells, so the rule applies and the missing target is a warning.
      const source = `${kb}\\.pair\\knowledge\\guide.md`
      fs.writeFile(source, '[Code](../../apps/website/page.tsx)')

      const { results } = await validateLinks({
        baseDir: kb,
        files: [source],
        fs,
        optionalLinkPatterns: ['../../apps/**'],
      })

      expect(results[0]?.valid).toBe(true)
      expect(results[0]?.errors).toHaveLength(0)
      expect(results[0]?.warnings).toHaveLength(1)
    })

    it('matches the written form when the target leaves the KB tree entirely', async () => {
      // Resolves above `C:\kb`, so the resolved form is `..\apps\y.md`: the
      // written form is the only stable spelling and stays a candidate.
      const source = `${kb}\\.pair\\knowledge\\guide.md`
      fs.writeFile(source, '[Code](../../../apps/y.md)')

      const { results } = await validateLinks({
        baseDir: kb,
        files: [source],
        fs,
        optionalLinkPatterns: ['../../../apps/**'],
      })

      expect(results[0]?.valid).toBe(true)
      expect(results[0]?.warnings).toHaveLength(1)
    })

    it('still errors when the climb lands back INSIDE the KB (depth-blind guard)', async () => {
      // From `.pair\knowledge\a\b\` two climbs reach `.pair\knowledge\`, so the
      // link resolves to `.pair\knowledge\apps\y.md` — an in-KB break the rule
      // `../../apps/**` must not silence, on Windows as on POSIX.
      const source = `${kb}\\.pair\\knowledge\\a\\b\\guide.md`
      fs.writeFile(source, '[Code](../../apps/y.md)')

      const { results } = await validateLinks({
        baseDir: kb,
        files: [source],
        fs,
        optionalLinkPatterns: ['../../apps/**'],
      })

      expect(results[0]?.valid).toBe(false)
      expect(results[0]?.errors[0]).toContain('Broken internal link')
    })

    it('matches the resolved form regardless of separators', async () => {
      const source = `${kb}\\.pair\\knowledge\\guide.md`
      fs.writeFile(source, '[Code](../../apps/website/page.tsx)')

      const { results } = await validateLinks({
        baseDir: kb,
        files: [source],
        fs,
        // Resolved form only: `apps\website\page.tsx` normalized to POSIX.
        optionalLinkPatterns: ['apps/**'],
      })

      expect(results[0]?.valid).toBe(true)
      expect(results[0]?.warnings).toHaveLength(1)
    })
  })
})
