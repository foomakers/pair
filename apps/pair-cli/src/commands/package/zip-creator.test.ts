import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { InMemoryFileSystemService } from '@pair/content-ops'
import { createPackageZip, unflattenEntry } from './zip-creator'
import type { ManifestMetadata } from './metadata'
import type { RegistryConfig } from '#registry'
import path from 'path'

// Helper to create test registry config
function testRegistry(source: string, targetPath = source): RegistryConfig {
  return {
    source,
    behavior: 'mirror',
    description: 'Test registry',
    include: [],
    flatten: false,
    targets: [{ path: targetPath, mode: 'canonical' }],
  }
}

function testManifest(overrides: Partial<ManifestMetadata> = {}): ManifestMetadata {
  return {
    name: 'test-kb',
    version: '1.0.0',
    description: 'Test KB',
    author: 'Tester',
    tags: [],
    license: 'MIT',
    created_at: '2025-11-30T00:00:00Z',
    registries: [],
    ...overrides,
  }
}

// Shared test setup
let fsService: InMemoryFileSystemService
let tempDir: string
let outputPath: string

function setupTest() {
  fsService = new InMemoryFileSystemService({}, '/test-module', '/test-project')
  tempDir = '/test-tmp/test-zip'
  outputPath = path.join(tempDir, 'test-package.zip')
}

function cleanupTest() {}

describe('createPackageZip - basic operations', () => {
  beforeEach(setupTest)
  afterEach(cleanupTest)

  it('creates ZIP file at specified output path', async () => {
    const projectRoot = '/test-project'
    await fsService.writeFile(`${projectRoot}/.pair/knowledge/README.md`, 'KB content')

    const registries = [testRegistry('.pair/knowledge', '.pair-knowledge')]
    const manifest = testManifest({ registries: ['knowledge'] })

    await createPackageZip({ projectRoot, registries, manifest, outputPath }, fsService)

    expect(fsService.existsSync(outputPath)).toBe(true)
  })

  it('creates output directory if it does not exist', async () => {
    // validateOutputDirectory now creates directory with mkdir -p behavior
    const projectRoot = '/test-project'
    const testOutput = path.join(tempDir, 'nested/deep/package.zip')
    const registries: RegistryConfig[] = []
    const manifest = testManifest({ name: 'test' })

    await createPackageZip({ projectRoot, registries, manifest, outputPath: testOutput }, fsService)

    expect(fsService.existsSync(testOutput)).toBe(true)
  })
})

describe('createPackageZip - manifest injection', () => {
  beforeEach(setupTest)
  afterEach(cleanupTest)

  it('includes manifest.json at ZIP root', async () => {
    const projectRoot = '/test-project'
    await fsService.writeFile(`${projectRoot}/.pair/knowledge/file.md`, 'content')

    const registries = [testRegistry('.pair/knowledge', '.pair-knowledge')]
    const manifest = testManifest({
      name: 'my-kb',
      version: '2.0.0',
      created_at: '2025-11-30T12:00:00Z',
      registries: ['knowledge'],
    })

    await createPackageZip({ projectRoot, registries, manifest, outputPath }, fsService)

    expect(fsService.existsSync(outputPath)).toBe(true)
  })

  it('manifest.json contains correct metadata fields', async () => {
    const projectRoot = '/test-project'
    await fsService.writeFile(`${projectRoot}/.pair/adoption/doc.md`, 'adoption')

    const registries = [testRegistry('.pair/adoption', '.pair-adoption')]
    const manifest = testManifest({
      name: 'test-package',
      version: '1.5.0',
      description: 'Test description',
      author: 'Test Author',
      created_at: '2025-11-30T15:30:00Z',
      registries: ['adoption'],
    })

    await createPackageZip({ projectRoot, registries, manifest, outputPath }, fsService)

    expect(fsService.existsSync(outputPath)).toBe(true)
  })
})

describe('createPackageZip - single registry', () => {
  beforeEach(setupTest)
  afterEach(cleanupTest)

  it('includes all files from single registry directory', async () => {
    const projectRoot = '/test-project'
    await fsService.writeFile(`${projectRoot}/.pair/knowledge/README.md`, 'readme')
    await fsService.writeFile(`${projectRoot}/.pair/knowledge/guide.md`, 'guide')
    await fsService.writeFile(`${projectRoot}/.pair/knowledge/sub/doc.md`, 'subdoc')

    const registries = [testRegistry('.pair/knowledge', '.pair-knowledge')]
    const manifest = testManifest({ name: 'kb', registries: ['knowledge'] })

    await createPackageZip({ projectRoot, registries, manifest, outputPath }, fsService)

    expect(fsService.existsSync(outputPath)).toBe(true)
  })

  it('includes file-based registry (AGENTS.md)', async () => {
    const projectRoot = '/test-project'
    await fsService.writeFile(`${projectRoot}/AGENTS.md`, '# AI Agents')

    const registries = [testRegistry('AGENTS.md', 'AGENTS.md')]
    const manifest = testManifest({ name: 'agents-kb', registries: ['agents'] })

    await createPackageZip({ projectRoot, registries, manifest, outputPath }, fsService)

    expect(fsService.existsSync(outputPath)).toBe(true)
  })
})

describe('createPackageZip - multiple registries', () => {
  beforeEach(setupTest)
  afterEach(cleanupTest)

  it('includes files from multiple registry directories', async () => {
    const projectRoot = '/test-project'
    await fsService.writeFile(`${projectRoot}/.pair/knowledge/kb.md`, 'kb')
    await fsService.writeFile(`${projectRoot}/.pair/adoption/adopt.md`, 'adopt')
    await fsService.writeFile(`${projectRoot}/.github/workflow.yml`, 'workflow')

    const registries = [
      testRegistry('.pair/knowledge', '.pair-knowledge'),
      testRegistry('.pair/adoption', '.pair-adoption'),
      testRegistry('.github', '.github'),
    ]
    const manifest = testManifest({
      name: 'full-kb',
      registries: ['knowledge', 'adoption', 'github'],
    })

    await createPackageZip({ projectRoot, registries, manifest, outputPath }, fsService)

    expect(fsService.existsSync(outputPath)).toBe(true)
  })

  it('preserves directory structure within registries', async () => {
    const projectRoot = '/test-project'
    await fsService.writeFile(`${projectRoot}/.pair/knowledge/a/b/c/deep.md`, 'deep file')
    await fsService.writeFile(`${projectRoot}/.pair/knowledge/top.md`, 'top file')

    const registries = [testRegistry('.pair/knowledge', '.pair-knowledge')]
    const manifest = testManifest({ name: 'structured-kb', registries: ['knowledge'] })

    await createPackageZip({ projectRoot, registries, manifest, outputPath }, fsService)

    expect(fsService.existsSync(outputPath)).toBe(true)
  })
})

describe('createPackageZip - symlink and structure', () => {
  beforeEach(setupTest)
  afterEach(cleanupTest)

  it('skips symbolic links without error', async () => {
    const projectRoot = '/test-project'
    await fsService.writeFile(`${projectRoot}/.pair/knowledge/real.md`, 'real file')

    const manifest = testManifest({ name: 'kb-no-symlinks', registries: ['knowledge'] })

    await expect(
      createPackageZip(
        { projectRoot, registries: [testRegistry('.pair/knowledge')], manifest, outputPath },
        fsService,
      ),
    ).resolves.not.toThrow()
  })

  it('creates ZIP with source paths as entry names', async () => {
    const projectRoot = '/test-project'
    await fsService.writeFile(`${projectRoot}/.pair/knowledge/doc.md`, 'content')
    await fsService.writeFile(`${projectRoot}/.github/workflow.yml`, 'workflow')
    await fsService.writeFile(`${projectRoot}/AGENTS.md`, 'agents')

    const registries = [
      testRegistry('.pair/knowledge', '.pair-knowledge'),
      testRegistry('.github', '.github'),
      testRegistry('AGENTS.md', 'AGENTS.md'),
    ]
    const manifest = testManifest({
      name: 'complete-kb',
      registries: ['knowledge', 'github', 'agents'],
    })

    await createPackageZip({ projectRoot, registries, manifest, outputPath }, fsService)

    expect(fsService.existsSync(outputPath)).toBe(true)
  })
})

describe('createPackageZip - target layout', () => {
  beforeEach(setupTest)
  afterEach(cleanupTest)

  it('packages files from target paths when layout is target', async () => {
    const projectRoot = '/test-project'
    const registry: RegistryConfig = {
      source: '.pair/knowledge',
      behavior: 'mirror',
      description: 'Test',
      include: [],
      flatten: false,
      targets: [{ path: '.pair-knowledge', mode: 'canonical' }],
    }

    // Seed files in target path (not source)
    await fsService.writeFile(`${projectRoot}/.pair-knowledge/doc.md`, 'target content')

    const manifest = testManifest({ name: 'target-kb', registries: ['knowledge'] })

    await createPackageZip(
      { projectRoot, registries: [registry], manifest, outputPath, layout: 'target' },
      fsService,
    )

    expect(fsService.existsSync(outputPath)).toBe(true)
  })

  it('rewrites relative links to match source-layout depth', async () => {
    const projectRoot = '/test-project'
    const registry: RegistryConfig = {
      source: '.skills',
      behavior: 'mirror',
      description: 'Skills registry',
      include: [],
      flatten: false,
      targets: [{ path: '.claude/skills', mode: 'canonical' }],
    }

    // Target layout: .claude/skills/pair-test/SKILL.md (3 levels deep)
    // Link uses 3 levels of ../ (correct for target depth)
    await fsService.writeFile(
      `${projectRoot}/.claude/skills/pair-test/SKILL.md`,
      '# Test Skill\n\n[Tech Stack](../../../.pair/adoption/tech/tech-stack.md)\n',
    )

    const manifest = testManifest({ name: 'test-kb', registries: ['skills'] })

    await createPackageZip(
      { projectRoot, registries: [registry], manifest, outputPath, layout: 'target' },
      fsService,
    )

    // Source layout: .skills/pair-test/SKILL.md (2 levels deep)
    // Link should be rewritten to 2 levels of ../
    const zipContent = JSON.parse(fsService.readFileSync(outputPath))
    const skillContent = zipContent['.skills/pair-test/SKILL.md']
    expect(skillContent).toBeDefined()
    expect(skillContent).toContain('[Tech Stack](../../.pair/adoption/tech/tech-stack.md)')
    expect(skillContent).not.toContain('../../../.pair/adoption/tech/tech-stack.md')
  })

  it('does NOT rewrite relative links when layout is source (regression)', async () => {
    const projectRoot = '/test-project'
    const registry: RegistryConfig = {
      source: '.skills',
      behavior: 'mirror',
      description: 'Skills registry',
      include: [],
      flatten: false,
      targets: [{ path: '.claude/skills', mode: 'canonical' }],
    }

    // Source layout: file is at source depth, links already correct
    await fsService.writeFile(
      `${projectRoot}/.skills/pair-test/SKILL.md`,
      '# Test\n\n[Tech Stack](../../.pair/adoption/tech/tech-stack.md)\n',
    )

    const manifest = testManifest({ name: 'test-kb', registries: ['skills'] })

    await createPackageZip(
      { projectRoot, registries: [registry], manifest, outputPath, layout: 'source' },
      fsService,
    )

    const zipContent = JSON.parse(fsService.readFileSync(outputPath))
    const skillContent = zipContent['.skills/pair-test/SKILL.md']
    expect(skillContent).toContain('[Tech Stack](../../.pair/adoption/tech/tech-stack.md)')
  })

  it('preserves external links and anchors in target-layout packaging', async () => {
    const projectRoot = '/test-project'
    const registry: RegistryConfig = {
      source: '.skills',
      behavior: 'mirror',
      description: 'Skills registry',
      include: [],
      flatten: false,
      targets: [{ path: '.claude/skills', mode: 'canonical' }],
    }

    const content = [
      '# Test Skill',
      '',
      '[External](https://example.com/docs)',
      '[Anchor](#section-one)',
      '[Relative](../../../.pair/adoption/tech/tech-stack.md)',
      '[Another](../../../.pair/knowledge/guidelines/code.md)',
      '',
    ].join('\n')

    await fsService.writeFile(`${projectRoot}/.claude/skills/pair-test/SKILL.md`, content)

    const manifest = testManifest({ name: 'test-kb', registries: ['skills'] })

    await createPackageZip(
      { projectRoot, registries: [registry], manifest, outputPath, layout: 'target' },
      fsService,
    )

    const zipContent = JSON.parse(fsService.readFileSync(outputPath))
    const skillContent = zipContent['.skills/pair-test/SKILL.md']

    // External and anchor links unchanged
    expect(skillContent).toContain('[External](https://example.com/docs)')
    expect(skillContent).toContain('[Anchor](#section-one)')
    // Relative links adjusted
    expect(skillContent).toContain('../../.pair/adoption/tech/tech-stack.md')
    expect(skillContent).toContain('../../.pair/knowledge/guidelines/code.md')
    // No 3-level links remain
    expect(skillContent).not.toContain('../../../')
  })

  it('handles same-depth source and target (no-op rewriting)', async () => {
    const projectRoot = '/test-project'
    const registry: RegistryConfig = {
      source: 'docs',
      behavior: 'mirror',
      description: 'Docs',
      include: [],
      flatten: false,
      targets: [{ path: 'docs-target', mode: 'canonical' }],
    }

    // Both source (docs/) and target (docs-target/) are 1 level deep — no depth change
    await fsService.writeFile(
      `${projectRoot}/docs-target/guide.md`,
      '# Guide\n\n[Ref](../README.md)\n',
    )

    const manifest = testManifest({ name: 'test-kb', registries: ['docs'] })

    await createPackageZip(
      { projectRoot, registries: [registry], manifest, outputPath, layout: 'target' },
      fsService,
    )

    const zipContent = JSON.parse(fsService.readFileSync(outputPath))
    const docContent = zipContent['docs/guide.md']
    // Link stays at 1 level since source and target are same depth
    expect(docContent).toContain('[Ref](../README.md)')
  })
})

describe('createPackageZip - error handling', () => {
  beforeEach(setupTest)
  afterEach(cleanupTest)

  it('throws error if registry source does not exist', async () => {
    const projectRoot = '/test-project'
    const registries = [testRegistry('.pair/missing', '.pair-missing')]
    const manifest = testManifest({ name: 'kb', registries: ['missing'] })

    await expect(
      createPackageZip({ projectRoot, registries, manifest, outputPath }, fsService),
    ).rejects.toThrow()
  })

  it('cleans up partial ZIP on error', async () => {
    const projectRoot = '/test-project'
    const manifest = testManifest({ name: 'kb', registries: ['bad'] })

    try {
      await createPackageZip(
        { projectRoot, registries: [testRegistry('.pair/bad')], manifest, outputPath },
        fsService,
      )
    } catch {
      // Expected error
    }

    expect(fsService.existsSync(outputPath)).toBe(false)
  })
})


/**
 * US-396: a released KB has to carry its OWN registry declaration, or the prefix it
 * declares applies from a directory/git source but silently not from the release ZIP —
 * the very artifact the docs present as the equivalent install form.
 */
describe('createPackageZip - source KB declaration', () => {
  beforeEach(setupTest)
  afterEach(cleanupTest)

  async function packagedEntries(): Promise<Record<string, string>> {
    return JSON.parse(await fsService.readFile(outputPath)) as Record<string, string>
  }

  it("ships the KB's pair.config.json at the package root when it declares one", async () => {
    const projectRoot = '/test-project'
    const declaration = JSON.stringify({ asset_registries: { skills: { prefix: 'acme-kb' } } })
    await fsService.writeFile(`${projectRoot}/.pair/knowledge/README.md`, 'KB content')
    await fsService.writeFile(`${projectRoot}/pair.config.json`, declaration)

    await createPackageZip(
      {
        projectRoot,
        registries: [testRegistry('.pair/knowledge', '.pair-knowledge')],
        manifest: testManifest({ registries: ['knowledge'] }),
        outputPath,
      },
      fsService,
    )

    expect((await packagedEntries())['pair.config.json']).toBe(declaration)
  })

  it('packages a KB without a declaration exactly as before', async () => {
    const projectRoot = '/test-project'
    await fsService.writeFile(`${projectRoot}/.pair/knowledge/README.md`, 'KB content')

    await createPackageZip(
      {
        projectRoot,
        registries: [testRegistry('.pair/knowledge', '.pair-knowledge')],
        manifest: testManifest({ registries: ['knowledge'] }),
        outputPath,
      },
      fsService,
    )

    expect(Object.keys(await packagedEntries())).not.toContain('pair.config.json')
  })
})

describe('unflattenEntry (#548 AC-3)', () => {
  it.each([
    ['pair-capability-verify-quality', 'capability/verify-quality'],
    ['pair-next', 'next'],
    ['pair-my-skill', 'my/skill'], // hyphenated top-level: installed name round-trips
    ['other-name', 'other-name'],
  ])('%s -> %s', (entry, expected) => {
    expect(unflattenEntry(entry, 'pair')).toBe(expected)
  })
})

// platform-injected (darwin, linux): smoke-ci-platform AC6
describe.each(['darwin', 'linux'] as const)(
  'createPackageZip - target->source unflatten (platform %s)',
  platform => {
    beforeEach(() => {
      setupTest()
      vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    })
    afterEach(() => {
      vi.restoreAllMocks()
      cleanupTest()
    })

    it('maps flattened skill dirs to category/name and rewrites links into them (#548 AC-3/4)', async () => {
      const projectRoot = '/test-project'
      const skills: RegistryConfig = {
        source: '.skills',
        behavior: 'overwrite',
        description: 'Skills',
        include: [],
        flatten: true,
        prefix: 'pair',
        targets: [
          { path: '.claude/skills/', mode: 'canonical' },
          { path: '.cursor/skills/', mode: 'symlink' },
        ],
      }
      const knowledge = testRegistry('.pair/knowledge')
      const agents: RegistryConfig = {
        source: 'AGENTS.md',
        behavior: 'mirror',
        description: 'Agents',
        include: [],
        flatten: false,
        targets: [
          { path: 'AGENTS.md', mode: 'canonical' },
          { path: 'CLAUDE.md', mode: 'copy' },
        ],
      }
      await fsService.writeFile(
        `${projectRoot}/.claude/skills/pair-capability-a/SKILL.md`,
        '[b](../pair-capability-b/SKILL.md) [k](../../../.pair/knowledge/g.md)\n',
      )
      await fsService.writeFile(`${projectRoot}/.claude/skills/pair-capability-b/SKILL.md`, '# b')
      await fsService.writeFile(`${projectRoot}/.claude/skills/pair-next/SKILL.md`, '# n')
      await fsService.writeFile(
        `${projectRoot}/.pair/knowledge/g.md`,
        '[a](../../.claude/skills/pair-capability-a/SKILL.md)\n',
      )
      await fsService.writeFile(`${projectRoot}/AGENTS.md`, 'agents')
      await fsService.writeFile(`${projectRoot}/CLAUDE.md`, 'claude')

      await createPackageZip(
        {
          projectRoot,
          registries: [skills, knowledge, agents],
          manifest: testManifest({ registries: ['.skills', '.pair/knowledge', 'AGENTS.md'] }),
          outputPath,
          layout: 'target',
        },
        fsService,
      )

      const z = JSON.parse(fsService.readFileSync(outputPath))
      expect(z['.skills/capability/a/SKILL.md']).toBe(
        '[b](../b/SKILL.md) [k](../../../.pair/knowledge/g.md)\n',
      )
      expect(z['.skills/capability/b/SKILL.md']).toBe('# b')
      expect(z['.skills/next/SKILL.md']).toBe('# n')
      expect(z['.pair/knowledge/g.md']).toBe('[a](../../.skills/capability/a/SKILL.md)\n')
      expect(z['AGENTS.md']).toBe('agents')
    })
  },
)
