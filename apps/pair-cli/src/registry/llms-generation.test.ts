import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { InMemoryFileSystemService, fileSystemService } from '@pair/content-ops'
import { generateLlmsTxt, writeProjectLlmsTxt } from './llms-generation'
import * as pathModule from 'node:path'
import { join } from 'node:path'
import type { Dirent } from 'node:fs'
import type { LlmsSourceFs } from './llms-generation'

function createFs(files: Record<string, string>): InMemoryFileSystemService {
  return new InMemoryFileSystemService(files, '/project', '/project')
}

describe('generateLlmsTxt', () => {
  it('generates llmstxt.org format with adoption and knowledge sections', async () => {
    const fs = createFs({
      '/project/.pair/adoption/product/PRD.md': '# Product Requirements Document\n\nContent.',
      '/project/.pair/adoption/tech/architecture.md': '# Architecture\n\nArch content.',
      '/project/.pair/adoption/tech/tech-stack.md': '# Tech Stack\n\nStack content.',
      '/project/.pair/knowledge/how-to/01-create-PRD.md': '# How to Create a PRD\n\nGuide content.',
      '/project/.pair/knowledge/how-to/10-implement.md':
        '# How to Implement a Task\n\nImpl content.',
    })

    const result = await generateLlmsTxt(fs, '/project')

    expect(result).toMatch(/^# pair/)
    expect(result).toContain('> AI-assisted development knowledge base')
    expect(result).toContain('## Adoption — Product')
    expect(result).toContain('- [Product Requirements Document](.pair/adoption/product/PRD.md)')
    expect(result).toContain('## Adoption — Tech')
    expect(result).toContain('- [Architecture](.pair/adoption/tech/architecture.md)')
    expect(result).toContain('- [Tech Stack](.pair/adoption/tech/tech-stack.md)')
    expect(result).toContain('## How-To Guides')
    expect(result).toContain('- [How to Create a PRD](.pair/knowledge/how-to/01-create-PRD.md)')
    expect(result).toContain('- [How to Implement a Task](.pair/knowledge/how-to/10-implement.md)')
  })

  it('indexes the decision log — ADRs are not the whole decision record', async () => {
    // `.pair/adoption/decision-log/` is where ADL/analysis entries land (ADRs live
    // under `adoption/tech/adr/`, already reached by the Tech section). Scanned by
    // no section, the index misrepresents the project's decision record as ADR-only:
    // an agent reading `.pair/llms.txt` for "why is eligibility one literal label"
    // finds nothing, and re-decides a question that was already settled.
    const fs = createFs({
      '/project/.pair/adoption/decision-log/2026-08-20-one-literal-label.md':
        '# Decision: eligibility is one literal label\n\nContent.',
    })

    const result = await generateLlmsTxt(fs, '/project')

    expect(result).toContain('## Adoption — Decisions')
    expect(result).toContain(
      '- [Decision: eligibility is one literal label](.pair/adoption/decision-log/2026-08-20-one-literal-label.md)',
    )
  })

  it('omits the decision-log section when the directory is absent', async () => {
    // Adopters without a decision log must be unaffected: `scanSection` returns []
    // for an absent directory and an empty section is never emitted.
    const fs = createFs({
      '/project/.pair/adoption/tech/tech-stack.md': '# Tech Stack\n\nContent.',
    })

    const result = await generateLlmsTxt(fs, '/project')

    expect(result).not.toContain('## Adoption — Decisions')
  })

  it('includes skills guide when present', async () => {
    const fs = createFs({
      '/project/.pair/knowledge/skills-guide.md': '# Skills Guide\n\nSkills overview.',
    })

    const result = await generateLlmsTxt(fs, '/project')

    expect(result).toContain('## Skills')
    expect(result).toContain('- [Skills Guide](.pair/knowledge/skills-guide.md)')
  })

  it('skips missing sections gracefully', async () => {
    const fs = createFs({
      '/project/.pair/adoption/tech/tech-stack.md': '# Tech Stack\n\nContent.',
    })

    const result = await generateLlmsTxt(fs, '/project')

    expect(result).toMatch(/^# pair/)
    expect(result).toContain('## Adoption — Tech')
    expect(result).not.toContain('## Adoption — Product')
    expect(result).not.toContain('## How-To Guides')
  })

  it('returns valid llmstxt.org with empty .pair directory', async () => {
    const fs = createFs({})

    const result = await generateLlmsTxt(fs, '/project')

    expect(result).toMatch(/^# pair/)
    expect(result).toContain('> AI-assisted development knowledge base')
    expect(result).not.toContain('## ')
  })

  it('extracts title from first heading in file', async () => {
    const fs = createFs({
      '/project/.pair/adoption/tech/way-of-working.md': '# Way of Working\n\nContent.',
    })

    const result = await generateLlmsTxt(fs, '/project')

    expect(result).toContain('- [Way of Working]')
  })

  it('falls back to filename when no heading found', async () => {
    const fs = createFs({
      '/project/.pair/adoption/tech/no-heading.md': 'Just content, no heading.',
    })

    const result = await generateLlmsTxt(fs, '/project')

    expect(result).toContain('- [no-heading]')
  })

  it('sorts entries by path within each section', async () => {
    const fs = createFs({
      '/project/.pair/adoption/tech/z-stack.md': '# Z Stack\nContent.',
      '/project/.pair/adoption/tech/a-arch.md': '# A Arch\nContent.',
    })

    const result = await generateLlmsTxt(fs, '/project')
    const aIdx = result.indexOf('[A Arch]')
    const zIdx = result.indexOf('[Z Stack]')

    expect(aIdx).toBeLessThan(zIdx)
  })
})

describe('writeProjectLlmsTxt', () => {
  it('writes .pair/llms.txt to project root', async () => {
    const fs = createFs({
      '/project/.pair/adoption/tech/arch.md': '# Architecture\nContent.',
    })
    const logs: string[] = []
    const pushLog = (_level: string, msg: string) => logs.push(msg)

    await writeProjectLlmsTxt(fs, '/project', pushLog as never)

    const content = await fs.readFile('/project/.pair/llms.txt')
    expect(content).toMatch(/^# pair/)
    expect(content).toContain('[Architecture]')
    expect(logs).toContain('Generated .pair/llms.txt')
  })

  it('warns on failure without throwing', async () => {
    const fs = createFs({})
    // Make writeFile throw
    const origWriteFile = fs.writeFile.bind(fs)
    fs.writeFile = async () => {
      throw new Error('disk full')
    }
    const logs: { level: string; msg: string }[] = []
    const pushLog = (level: string, msg: string) => logs.push({ level, msg })

    await writeProjectLlmsTxt(fs, '/project', pushLog as never)

    expect(logs.some(l => l.level === 'warn' && l.msg.includes('Failed'))).toBe(true)
    fs.writeFile = origWriteFile
  })
})

describe('llms-index-conformance', () => {
  // What this file guards, since #416: the generator's OUTPUT SHAPE against the real
  // repo tree — the sections an adopter's index must carry. It no longer asserts the
  // committed `.pair/llms.txt` equals that output.
  //
  // That byte-for-byte equality moved, whole, to the named gate
  // `packages/dev-tools/src/quality-gates/llms-txt-drift-check.ts` (`pnpm
  // llms-index:check`, wired into `ci.yml` and the root `quality-gate`). It landed
  // here first, in #216/PR #443, as the fastest way to pin a real miss
  // (`story-local-markers.md`, in the KB tree and absent from the index on both the
  // branch and `main`); #416 owns the coverage properly and the story says REPLACE
  // this, do not duplicate it. Two byte-equality guards over one file is the "two
  // definitions that drift apart" smell the story exists to remove — and the vitest
  // experience here was the one AC2 rejects by name: a raw string diff over a
  // 400-line file, with no missing/extra list and no regeneration command.
  //
  // These cases stay because they are NOT drift assertions. They say what the
  // generator must index for any tree of this layout, so a regression in
  // `sectionDefs` fails loudly instead of being frozen as "conformant" by whatever
  // bytes happen to be committed — the exact trap the byte-equality guard set when it
  // pinned an output that carried no Adoption sections at all.

  const REPO_ROOT = join(__dirname, '../../../..')

  describe('generateLlmsTxt over the real repo tree — the sections the index must carry', () => {
    // The generator scanned `.pair/product/adopted` / `.pair/tech/adopted` —
    // directories no shipped dataset ever created — so the index every agent reads
    // to find project context carried NO Adoption sections at all: an adopting
    // project ran `pair-cli install` and got an llms.txt missing its own PRD,
    // architecture and tech-stack, the highest-value entries in the file, with
    // nothing reporting it. The byte-equality guard in
    // `packages/dev-tools/src/quality-gates/llms-txt-drift-check.ts` pins whatever
    // the generator emits, so without this case the wrong output would be asserted
    // correct.
    it('indexes the project adoption files from the real layout', async () => {
      const generated = await generateLlmsTxt(fileSystemService, REPO_ROOT)

      expect(generated).toContain('## Adoption — Product')
      expect(generated).toContain('## Adoption — Tech')
      expect(generated).toContain('(.pair/adoption/tech/tech-stack.md)')
      expect(generated).toContain('(.pair/adoption/tech/architecture.md)')
      expect(generated).toContain('(.pair/adoption/product/PRD.md)')
      expect(generated).not.toMatch(/\.pair\/(product|tech)\/adopted/)
    })

    // 50 ADL / analysis entries live in `.pair/adoption/decision-log/` and were
    // reachable from no section, while `adoption/tech/adr/**` was indexed — so the
    // index presented this project's decision record as ADR-only. Concrete failure:
    // an agent reads `.pair/llms.txt` (the index this story exists to repair) looking
    // for why eligibility is one literal label, and neither
    // `2026-08-20-eligibility-is-one-literal-label-until-the-filter-widens.md` nor
    // `2026-08-20-eligibility-schema-lives-in-collaboration-automation.md` is listed.
    it('indexes the decision log, not just the ADRs', async () => {
      const generated = await generateLlmsTxt(fileSystemService, REPO_ROOT)

      expect(generated).toContain('## Adoption — Decisions')
      expect(generated).toContain(
        '(.pair/adoption/decision-log/2026-08-20-eligibility-is-one-literal-label-until-the-filter-widens.md)',
      )
    })

    it('indexes the automation policy shipped by #216', async () => {
      const generated = await generateLlmsTxt(fileSystemService, REPO_ROOT)

      expect(generated).toContain(
        '(.pair/knowledge/guidelines/collaboration/automation/automation-policy.md)',
      )
    })
  })
})

describe('llms-generation.win32', () => {
  /**
   * The THIRD environment axis of the same invariant `.gitattributes` (line terminator)
   * and the code-unit comparator (collation) already close: `.pair/llms.txt` must be
   * byte-reproducible on any machine that checks it out, and Windows is not excluded as
   * a development platform (ADL
   * `2026-09-01-a-byte-compared-generated-artifact-sorts-by-codepoint.md`).
   *
   * `path.join` is PLATFORM-BOUND. Building an entry path with it emitted
   * `.pair/knowledge/...` on POSIX and `.pair\knowledge\...` on Windows — a link form no
   * markdown renderer and no agent resolves, shipped into every adopter's `.pair/llms.txt`
   * by `pair-cli install`/`update`, and undetectable by the drift gate, which reports it
   * as 562 missing + 562 extra lines closing with the bare "regenerate and commit".
   *
   * WHY THIS FILE MOCKS `path`, and why that is not faking the boundary: Node's own
   * `lib/path.js` ends with `module.exports = isWindows ? win32 : posix`, so on Windows
   * `require('path')` IS `path.win32` — the object substituted below is Node's REAL win32
   * implementation, taken from the REAL `path` module of the running Node, not a
   * hand-written stand-in. Running the generator against it is the only way a POSIX CI can
   * execute the Windows row at all: on POSIX, `join` and `posix.join` are the same
   * function, so no fixture can tell the fixed code from the broken code.
   *
   * The in-memory file system normalizes `\` to `/` before its lookup because the Win32
   * file APIs accept both separators interchangeably — a Windows machine finds
   * `C:\repo\.pair\adoption` and `C:\repo/.pair/adoption` alike. Only the EMITTED ENTRY
   * STRINGS are under test.
   */

  /**
   * A read-only in-memory tree keyed by POSIX paths, tolerant of either separator on the
   * way in — the tolerance the Win32 file APIs themselves have.
   */
  function createFs(files: Record<string, string>): LlmsSourceFs {
    const normalize = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')
    const paths = Object.keys(files).map(normalize)

    const childrenOf = (dir: string): { name: string; directory: boolean }[] => {
      const prefix = `${dir}/`
      const seen = new Map<string, boolean>()
      for (const p of paths) {
        if (!p.startsWith(prefix)) continue
        const rest = p.slice(prefix.length)
        const slash = rest.indexOf('/')
        const name = slash === -1 ? rest : rest.slice(0, slash)
        seen.set(name, slash !== -1 || (seen.get(name) ?? false))
      }
      return [...seen].map(([name, directory]) => ({ name, directory }))
    }

    return {
      exists: async path => {
        const target = normalize(path)
        return paths.includes(target) || paths.some(p => p.startsWith(`${target}/`))
      },
      readdir: async path =>
        childrenOf(normalize(path)).map(
          entry => ({ name: entry.name, isDirectory: () => entry.directory }) as unknown as Dirent,
        ),
      readFile: async file => {
        const content = files[normalize(file)]
        if (content === undefined) throw new Error(`ENOENT: ${file}`)
        return content
      },
    }
  }

  const TREE: Record<string, string> = {
    '/project/.pair/adoption/product/PRD.md': '# Product Requirements Document\n',
    '/project/.pair/adoption/decision-log/2026-09-01-a-decision.md': '# A Decision\n',
    '/project/.pair/knowledge/how-to/01-create-PRD.md': '# How to Create a PRD\n',
    '/project/.pair/knowledge/guidelines/testing/README.md': '# Testing Guidelines\n',
    // The separator-sensitive pair: `a/b.md` vs `a5.md` differ first at the separator,
    // and `/` (0x2F) sorts BELOW `5` (0x35) while `\` (0x5C) sorts ABOVE it.
    '/project/.pair/knowledge/guidelines/a/b.md': '# B\n',
    '/project/.pair/knowledge/guidelines/a5.md': '# A5\n',
    '/project/.pair/knowledge/guidelines/collaboration/templates/pr-template.md': '# PR Template\n',
    '/project/.pair/knowledge/skills-guide.md': '# Skills Guide\n',
  }

  /**
   * The exact document the generator must emit for `TREE` — separators included. Written
   * as a literal rather than derived from `posix.join`, so the assertion cannot be
   * satisfied by the same platform-bound call it is meant to catch.
   */
  const EXPECTED = [
    '# pair',
    '',
    '> AI-assisted development knowledge base for this project.',
    '',
    '## Adoption — Product',
    '',
    '- [Product Requirements Document](.pair/adoption/product/PRD.md)',
    '',
    '## Adoption — Decisions',
    '',
    '- [A Decision](.pair/adoption/decision-log/2026-09-01-a-decision.md)',
    '',
    '## How-To Guides',
    '',
    '- [How to Create a PRD](.pair/knowledge/how-to/01-create-PRD.md)',
    '',
    '## Guidelines',
    '',
    '- [B](.pair/knowledge/guidelines/a/b.md)',
    '- [A5](.pair/knowledge/guidelines/a5.md)',
    '- [PR Template](.pair/knowledge/guidelines/collaboration/templates/pr-template.md)',
    '- [Testing Guidelines](.pair/knowledge/guidelines/testing/README.md)',
    '',
    '## Skills',
    '',
    '- [Skills Guide](.pair/knowledge/skills-guide.md)',
    '',
  ].join('\n')

  describe('generateLlmsTxt on Windows (`path` bound to Node’s real win32 implementation)', () => {
    let generateLlmsTxt: (typeof import('./llms-generation'))['generateLlmsTxt']
    beforeAll(async () => {
      vi.resetModules()
      vi.doMock('path', async () => {
        const actual = await vi.importActual<typeof import('path')>('path')
        return { ...actual.win32, win32: actual.win32, posix: actual.posix, default: actual.win32 }
      })
      ;({ generateLlmsTxt } = await import('./llms-generation.js'))
    })
    afterAll(() => {
      vi.doUnmock('path')
      vi.resetModules()
    })

    it('is a smoke check that the win32 flavour is really in force', () => {
      // Guards the whole file: if the mock stopped applying, every assertion below would
      // pass on POSIX for the wrong reason.
      expect(pathModule.win32.join('.pair/knowledge/guidelines', 'nested', 'a.md')).toBe(
        '.pair\\knowledge\\guidelines\\nested\\a.md',
      )
    })

    it('emits the SAME bytes a POSIX machine emits for the same tree', async () => {
      const result = await generateLlmsTxt(createFs(TREE), '/project')

      expect(result).toBe(EXPECTED)
    })

    it('emits no backslash in any entry path, at any nesting depth', async () => {
      const result = await generateLlmsTxt(createFs(TREE), '/project')

      const entryPaths = [...result.matchAll(/^- \[[^\]]*\]\(([^)]*)\)$/gm)].map(m => m[1] ?? '')
      expect(entryPaths.length).toBe(8)
      expect(entryPaths.filter(p => p.includes('\\'))).toEqual([])
    })

    it('still finds the sections: the file-system access keeps the platform separator', async () => {
      // The fix is scoped to the EMITTED path. Reading the tree must keep using the
      // platform's own `join`, or a real Windows machine would index nothing and the
      // gate would report a broken setup instead of drift.
      const result = await generateLlmsTxt(createFs(TREE), '/project')

      expect(result).toContain('## Guidelines')
      expect(result).toContain('## Skills')
    })

    it('ORDERS by the POSIX path: the separator is a sort key, not only a link', async () => {
      // Not a second spelling of the assertion above. The comparator is code-unit order
      // over the emitted path, so the separator's own code point decides sibling order:
      // `a/b.md` vs `a5.md` differ at `/` (0x2F) vs `5` (0x35) — `a/b.md` first — while
      // `a\b.md` vs `a5.md` differ at `\` (0x5C) vs `5` — `a5.md` first. A Windows-built
      // index would therefore also REORDER entries, not merely spell them differently,
      // which is the determinism the ADL's code-unit comparator exists to buy.
      const result = await generateLlmsTxt(createFs(TREE), '/project')

      const guidelines = result.slice(result.indexOf('## Guidelines'), result.indexOf('## Skills'))
      const titles = [...guidelines.matchAll(/^- \[([^\]]*)\]/gm)].map(m => m[1])
      expect(titles).toEqual(['B', 'A5', 'PR Template', 'Testing Guidelines'])
    })
  })
})
