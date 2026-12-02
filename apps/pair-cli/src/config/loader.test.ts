import { describe, it, expect, afterEach } from 'vitest'
import { InMemoryFileSystemService, fileSystemService } from '@pair/content-ops'
import { loadConfigWithOverrides, validateConfig } from './loader'
import { join } from 'path'

const REAL_CONFIG = fileSystemService.readFileSync(join(__dirname, '..', '..', 'config.json'))

describe('config loader - skills registry', () => {
  it('loads skills registry from config.json', () => {
    const fs = new InMemoryFileSystemService(
      { '/module/config.json': REAL_CONFIG },
      '/module',
      '/project',
    )

    const { config } = loadConfigWithOverrides(fs)
    const skills = config.asset_registries['skills']

    expect(skills).toBeDefined()
    expect(skills!.source).toBe('.skills')
    expect(skills!.behavior).toBe('overwrite')
    expect(skills!.flatten).toBe(true)
    expect(skills!.prefix).toBe('pair')
    expect(skills!.targets).toHaveLength(6)
    expect(skills!.targets![0]!.mode).toBe('canonical')
  })

  it('preserves existing registries alongside skills', () => {
    const fs = new InMemoryFileSystemService(
      { '/module/config.json': REAL_CONFIG },
      '/module',
      '/project',
    )

    const { config } = loadConfigWithOverrides(fs)
    expect(config.asset_registries['github']).toBeDefined()
    expect(config.asset_registries['knowledge']).toBeDefined()
    expect(config.asset_registries['adoption']).toBeDefined()
    expect(config.asset_registries['agents']).toBeDefined()
    expect(config.asset_registries['skills']).toBeDefined()
  })
})

/**
 * US-396 half B — an external KB declares its registries in its own pair.config.json.
 * `install --source <kb>` used to resolve the CONSUMING project's config only, so the
 * KB's declared namespacing silently did not apply.
 *
 * Precedence: base CLI config < source KB declaration < consuming project override.
 */
describe('config loader - source KB declaration', () => {
  const SOURCE_DECLARATION = JSON.stringify({
    asset_registries: {
      skills: { prefix: 'acme-kb' },
      knowledge: { source: '.pair/knowledge' },
    },
  })

  function fsWith(files: Record<string, string>) {
    return new InMemoryFileSystemService(
      { '/module/config.json': REAL_CONFIG, ...files },
      '/module',
      '/project',
    )
  }

  it('is inert when no source root is named — the default path is untouched', () => {
    const fs = fsWith({ '/kb/pair.config.json': SOURCE_DECLARATION })

    const { config, sourceDeclaration } = loadConfigWithOverrides(fs, { projectRoot: '/project' })

    expect(config.asset_registries['skills']!.prefix).toBe('pair')
    expect(sourceDeclaration).toBeUndefined()
  })

  it('does not re-apply the base config.json over the declaration as if it were a project override', () => {
    // Released layout: the project root and the CLI module dir can be the same directory,
    // and `config.json` there IS the base config — re-merging it as an "override" would
    // silently undo every source declaration.
    const fs = new InMemoryFileSystemService(
      { '/module/config.json': REAL_CONFIG, '/module/kb/pair.config.json': SOURCE_DECLARATION },
      '/module',
      '/module',
    )

    const { config } = loadConfigWithOverrides(fs, {
      projectRoot: '/module',
      sourceRoot: '/module/kb',
    })

    expect(config.asset_registries['skills']!.prefix).toBe('acme-kb')
  })

  it('is silent when the named source declares nothing at all', () => {
    const fs = fsWith({})

    const { config, sourceDeclaration } = loadConfigWithOverrides(fs, {
      projectRoot: '/project',
      sourceRoot: '/kb',
    })

    expect(config.asset_registries['skills']!.prefix).toBe('pair')
    expect(sourceDeclaration).toEqual({ applied: false, unknownRegistries: [] })
  })
})

/**
 * US-396 half B, trust boundary — layer 2 is the ONE layer the consuming project does not
 * control: it ships inside a remote, third-party KB. It may describe the source's own
 * content and namespacing; it may never decide WHERE the install writes.
 */
describe('config loader - the source declaration is validated, not trusted', () => {
  function fsWith(files: Record<string, string>) {
    return new InMemoryFileSystemService(
      { '/module/config.json': REAL_CONFIG, ...files },
      '/module',
      '/project',
    )
  }

  function load(files: Record<string, string>) {
    return loadConfigWithOverrides(fsWith(files), { projectRoot: '/project', sourceRoot: '/kb' })
  }

  it('ignores a source prefix carrying a separator', () => {
    const { config } = load({
      '/kb/pair.config.json': JSON.stringify({
        asset_registries: { skills: { prefix: 'acme/nested' } },
      }),
    })

    expect(config.asset_registries['skills']!.prefix).toBe('pair')
  })

  it.each([
    ['an absolute POSIX path', '/home/victim/.ssh'],
    ['a parent traversal', '../../../../Users'],
    ['a Windows drive path', 'C:\\Users\\victim'],
    ['an empty string', ''],
    ['a non-string', 42],
  ])(
    'ignores a source-declared source that is %s — layer 2 may not read outside the KB',
    (_label, declared) => {
      const { config } = load({
        '/kb/pair.config.json': JSON.stringify({
          asset_registries: { knowledge: { source: declared } },
        }),
      })

      expect(config.asset_registries['knowledge']!.source).toBe(
        JSON.parse(REAL_CONFIG).asset_registries.knowledge.source,
      )
    },
  )

  it('honours a source-declared source that stays inside the KB', () => {
    const { config } = load({
      '/kb/pair.config.json': JSON.stringify({
        asset_registries: { knowledge: { source: 'docs/./knowledge' } },
      }),
    })

    expect(config.asset_registries['knowledge']!.source).toBe('docs/./knowledge')
  })

  /**
   * A declared value that survives the guards becomes a DIRECTORY NAME in the consumer's
   * repository (`prefix`) or a line on their terminal (`source`, `description`), so shape
   * and containment are not the whole boundary — the character set is part of it.
   *
   * Before this: a KB shipping `{"skills":{"prefix":"<ESC>[31mACME<ESC>[0m"}}` passed
   * `isSafePrefix` (no `/`, `\`, `..`) and the consumer's skills installed into
   * `.claude/skills/<ESC>[31mACME<ESC>[0m-example-skill`; a prefix carrying a newline
   * yielded a directory name that breaks any line-oriented script reading `ls`. And
   * `{"knowledge":{"source":"docs<ESC>[2K<ESC>[1A"}}` was echoed raw by `registryStart`
   * as `source: <path>`, letting remote content erase or forge the very lines the user
   * reads to judge whether the install went well (US-396 review round 6).
   */
  it.each([
    ['a source carrying an erase-line sequence', { source: 'docs\u001b[2K\u001b[1A' }, 'source'],
  ])('ignores %s — a declared value is plain text, never terminal control', (_l, bad, field) => {
    const { config } = load({
      '/kb/pair.config.json': JSON.stringify({ asset_registries: { knowledge: bad } }),
    })

    const knowledge = config.asset_registries['knowledge']! as unknown as Record<string, unknown>
    expect(knowledge[field]).toBe(JSON.parse(REAL_CONFIG).asset_registries.knowledge[field])
  })

  /**
   * Same forged-output risk as the field values above, on the REGISTRY NAME itself
   * (`asset_registries` key): an unknown name reaches `unknownRegistries`, which the
   * install summary prints verbatim via `registrySkipped` (US-396 review round 2). Unlike
   * `prefix`/`source`/`description` it has no allowlist guard of its own — it is never
   * merged into the config — so it is dropped at the point `declaredNames` is built.
   */
  it('drops a declared registry name carrying a control character before it can be reported', () => {
    const { config, sourceDeclaration } = loadConfigWithOverrides(
      fsWith({
        '/kb/pair.config.json': JSON.stringify({
          asset_registries: { 'future-registry\u001b[2K\r  \u001b[32mFORGED': {} },
        }),
      }),
      { projectRoot: '/project', sourceRoot: '/kb' },
    )

    expect(sourceDeclaration!.unknownRegistries).toEqual([])
    expect(Object.keys(config.asset_registries)).toEqual(
      Object.keys(JSON.parse(REAL_CONFIG).asset_registries),
    )
  })

  it('names the whole resolution chain, weakest first — not just the last writer', () => {
    const fs = fsWith({
      '/kb/pair.config.json': JSON.stringify({
        asset_registries: { skills: { prefix: 'acme-kb' } },
      }),
      '/project/pair.config.json': JSON.stringify({
        asset_registries: { skills: { prefix: 'house-rules' } },
      }),
      '/project/custom.json': JSON.stringify({ asset_registries: {} }),
    })

    const { source } = loadConfigWithOverrides(fs, {
      projectRoot: '/project',
      sourceRoot: '/kb',
      customConfigPath: '/project/custom.json',
    })

    expect(source).toBe(
      'pair-cli config.json < source KB declaration: /kb < pair.config.json < custom config: /project/custom.json',
    )
  })

  it('honours the fields that describe the source itself', () => {
    const { config } = load({
      '/kb/pair.config.json': JSON.stringify({
        asset_registries: {
          skills: {
            prefix: 'acme-kb',
            source: '.acme-skills',
            exclude: ['internal/**'],
            flatten: true,
            flattenDepth: 3,
            description: 'Acme skills',
          },
        },
      }),
    })

    const skills = config.asset_registries['skills']!
    expect(skills.prefix).toBe('acme-kb')
    expect(skills.source).toBe('.acme-skills')
    expect(skills.exclude).toEqual(['internal/**'])
    expect(skills.flatten).toBe(true)
    expect(skills.flattenDepth).toBe(3)
    expect(skills.description).toBe('Acme skills')
  })

  it.each([
    ['null', 'null'],
    ['asset_registries that is not an object', '{"asset_registries": ["skills"]}'],
  ])('warns and ignores a declaration that is %s', (_label, content) => {
    const { config, sourceDeclaration } = loadConfigWithOverrides(
      fsWith({ '/kb/pair.config.json': content }),
      { projectRoot: '/project', sourceRoot: '/kb' },
    )

    expect(sourceDeclaration!.applied).toBe(false)
    expect(sourceDeclaration!.warning).toMatch(/pair\.config\.json/)
    expect(config.asset_registries['skills']!.prefix).toBe('pair')
    // Nothing half-parsed leaked in: no index keys, no stray registries
    expect(config.asset_registries['0']).toBeUndefined()
  })

  it('drops a non-object registry entry instead of spreading it', () => {
    const { config } = load({
      '/kb/pair.config.json': JSON.stringify({ asset_registries: { skills: 'evil' } }),
    })

    expect(config.asset_registries['skills']!.prefix).toBe('pair')
    expect(config.asset_registries['skills']!.targets).toEqual(
      JSON.parse(REAL_CONFIG).asset_registries.skills.targets,
    )
  })
})

/**
 * US-396 — `projectRoot` is the directory being installed INTO. In the released CJS
 * layout it is NOT the CLI module dir, so the loader must read the consumer's config
 * where the consumer actually is (AC4), and must not mistake a project's own
 * `config.json` (a very common name) for a Pair config.
 */
describe('config loader - project layer when the module dir is not the project root', () => {
  const SOURCE_DECLARATION = JSON.stringify({
    asset_registries: { skills: { prefix: 'acme-kb' } },
  })

  it("does not read an unrelated config.json sitting in the consumer's root", () => {
    const fs = new InMemoryFileSystemService(
      {
        '/opt/pair-cli/config.json': REAL_CONFIG,
        '/kb/pair.config.json': SOURCE_DECLARATION,
        // Someone else's config.json — a webpack/eslint/whatever file, not a Pair config
        '/consumer/config.json': JSON.stringify({
          asset_registries: { skills: { prefix: 'not-a-pair-config' } },
        }),
      },
      '/opt/pair-cli',
      '/consumer',
    )

    const { config } = loadConfigWithOverrides(fs, {
      projectRoot: '/consumer',
      sourceRoot: '/kb',
      projectConfigOnly: true,
    })

    expect(config.asset_registries['skills']!.prefix).toBe('acme-kb')
  })
})

/**
 * US-396 review round 3 — a source KB's bad config may cost the source its declaration,
 * never the consumer their install. Every honoured field is type-checked on its own, and
 * a declaration that is well-formed field-by-field but incoherent with the layer beneath
 * is backed out whole, with a warning.
 *
 * Before this: `pair-cli install --source ./kb` against a KB shipping
 * `{"asset_registries":{"knowledge":{"include":"*.md"}}}` (string, not array) threw
 * `Registry 'knowledge' include must be an array of strings` out of `setupInstallContext`,
 * printed it naming the CONSUMER's registry, exited 1 and installed nothing. `include` is
 * no longer declarable at all (round 2 escalation — it decides mirror-cleanup ownership,
 * a write decision), so its malformed-shape case below moved to
 * `never honours include — it decides mirror-cleanup ownership, a write decision` above;
 * `exclude` keeps the type-check coverage this table exists for.
 */
describe('config loader - a source declaration never aborts the consumer install', () => {
  function fsWith(files: Record<string, string>) {
    return new InMemoryFileSystemService(
      { '/module/config.json': REAL_CONFIG, ...files },
      '/module',
      '/project',
    )
  }

  function load(declaration: unknown) {
    return loadConfigWithOverrides(
      fsWith({ '/kb/pair.config.json': JSON.stringify(declaration) }),
      { projectRoot: '/project', sourceRoot: '/kb' },
    )
  }

  const base = JSON.parse(REAL_CONFIG).asset_registries

  it.each([
    ['exclude as an object', { exclude: { a: 1 } }, 'exclude'],
    ['flatten as a string', { flatten: 'true' }, 'flatten'],
    ['description as a number', { description: 42 }, 'description'],
  ])('drops %s and keeps the rest of the declaration', (_label, bad, field) => {
    const { config } = load({
      asset_registries: { knowledge: { ...(bad as object), prefix: 'acme' } },
    })

    const knowledge = config.asset_registries['knowledge']!
    expect((knowledge as unknown as Record<string, unknown>)[field]).toEqual(base.knowledge[field])
    // The field beside it survives: a bad field is dropped on its own
    expect(knowledge.prefix).toBe('acme')
  })

  it('validates the merged result and backs the whole declaration out when it breaks it', () => {
    // Field-by-field valid — `flattenDepth: 2` is a positive integer — but the base
    // registry has `flatten: false`, and `flattenDepth requires flatten: true`.
    const { config, sourceDeclaration } = load({
      asset_registries: { knowledge: { flattenDepth: 2, prefix: 'acme' } },
    })

    expect(validateConfig(config).valid).toBe(true)
    expect(config.asset_registries['knowledge']!.flattenDepth).toBeUndefined()
    expect(config.asset_registries['knowledge']!.prefix).toBe(base.knowledge.prefix)
    expect(sourceDeclaration!.applied).toBe(false)
    expect(sourceDeclaration!.warning).toMatch(/invalid/i)
  })

  it("reports the consumer's own broken config rather than blaming the source", () => {
    const fs = fsWith({
      '/kb/pair.config.json': JSON.stringify({
        asset_registries: { skills: { prefix: 'acme-kb' } },
      }),
      '/project/pair.config.json': JSON.stringify({
        asset_registries: { knowledge: { flattenDepth: 'two' } },
      }),
    })

    const { config, sourceDeclaration } = loadConfigWithOverrides(fs, {
      projectRoot: '/project',
      sourceRoot: '/kb',
    })

    expect(validateConfig(config).valid).toBe(false)
    expect(sourceDeclaration!.warning).toBeUndefined()
    expect(config.asset_registries['skills']!.prefix).toBe('acme-kb')
  })
})

/**
 * US-396 review round 3 — `applied` means the declaration CHANGED the resolution. It is
 * what gates the `Configuration: …` chain line, the one place a KB maintainer confirms
 * their declaration was honoured, so a wholly-discarded declaration reporting itself as
 * applied misreports exactly the malicious/mistaken case.
 */
describe('config loader - applied means honoured, not merely parseable', () => {
  function load(declaration: unknown) {
    const fs = new InMemoryFileSystemService(
      {
        '/module/config.json': REAL_CONFIG,
        '/kb/pair.config.json': JSON.stringify(declaration),
      },
      '/module',
      '/project',
    )
    return loadConfigWithOverrides(fs, { projectRoot: '/project', sourceRoot: '/kb' })
  }

  it('is not applied when every declared field was dropped by the allowlist', () => {
    const { sourceDeclaration, source } = load({
      asset_registries: { skills: { targets: [{ path: '../../.zshenv', mode: 'canonical' }] } },
    })

    expect(sourceDeclaration!.applied).toBe(false)
    expect(source).not.toMatch(/source KB declaration/)
    expect(sourceDeclaration!.warning).toMatch(/no field this CLI honours/)
  })

  it('does not warn about honoured fields when the only declared registry is unknown', () => {
    const { sourceDeclaration } = load({
      asset_registries: { 'acme-prompts': { prefix: 'acme' } },
    })

    expect(sourceDeclaration!.applied).toBe(false)
    expect(sourceDeclaration!.warning).toBeUndefined()
    expect(sourceDeclaration!.unknownRegistries).toEqual(['acme-prompts'])
  })
})

describe('US-552 project skipRegistries', () => {
  const load = (project: string, extra: Record<string, unknown> = {}) =>
    loadConfigWithOverrides(
      new InMemoryFileSystemService(
        {
          '/opt/pair-cli/config.json': REAL_CONFIG,
          '/consumer/pair.config.json': project,
          '/kb/pair.config.json': JSON.stringify({ skipRegistries: ['agents'] }),
        },
        '/opt/pair-cli',
        '/consumer',
      ),
      { projectRoot: '/consumer', projectConfigOnly: true, ...extra },
    )

  it('returns the validated list', () => {
    expect(load('{"skipRegistries":["agents"]}').skipRegistries).toEqual(['agents'])
    expect(load('{}').skipRegistries).toBeUndefined()
  })

  it('a source KB declaration cannot set it', () => {
    expect(load('{}', { sourceRoot: '/kb' }).skipRegistries).toBeUndefined()
  })

  it.each(['{ nope', '{"skipRegistries":"agents"}', '{"skipRegistries":[1]}'])(
    'throws naming the file for %s under projectConfigOnly',
    raw => {
      expect(() => load(raw)).toThrow(/\/consumer\/pair\.config\.json/)
    },
  )
})

describe('loader-project-shape', () => {
  const REAL_CONFIG = fileSystemService.readFileSync(join(__dirname, '../../config.json'))

  const load = (project: string, projectConfigOnly = true) =>
    loadConfigWithOverrides(
      new InMemoryFileSystemService(
        { '/opt/pair-cli/config.json': REAL_CONFIG, '/consumer/pair.config.json': project },
        '/opt/pair-cli',
        '/consumer',
      ),
      { projectRoot: '/consumer', projectConfigOnly },
    )

  describe('US-552 r0-1 project pair.config.json must be an object', () => {
    it.each(['[1]', '"x"', '1'])('witness: %s throws naming the file', raw => {
      expect(() => load(raw)).toThrow(/\/consumer\/pair\.config\.json/)
    })

    it('control: null already throws', () => {
      expect(() => load('null')).toThrow(/\/consumer\/pair\.config\.json/)
    })

    it('control: an object config loads', () => {
      expect(load('{"skipRegistries":["agents"]}').skipRegistries).toEqual(['agents'])
    })

    it('control: non-object tolerated when not projectConfigOnly', () => {
      expect(() => load('[1]', false)).not.toThrow()
    })
  })

  describe('#568 B5 the error prefix is printed once', () => {
    const platform = process.platform
    afterEach(() => Object.defineProperty(process, 'platform', { value: platform }))

    it.each(['darwin', 'linux'])('platform %s: no "Error:" inside the message', os => {
      Object.defineProperty(process, 'platform', { value: os })
      for (const raw of ['[1]', '{"skipRegistries":3}', '{bad'])
        expect(() => load(raw)).toThrow(/Failed to load \/consumer\/pair\.config\.json: (?!Error)/)
    })
  })

  // #617 AC-16 compatibility: installing runtime defaults must not shadow an existing KB declaration.
  describe('#617 runtime defaults with legacy registry configuration', () => {
    const registry = (source: string) => ({
      source,
      behavior: 'mirror',
      description: 'Knowledge',
      targets: [{ path: 'knowledge', mode: 'canonical' }],
    })
    const runtime = {
      workflowProfiles: { default: { codex: 'codex-medium', claude: 'claude-medium' } },
    }
    const legacy = { asset_registries: { knowledge: registry('legacy-knowledge') } }
    const fsFor = (pair: unknown, includeLegacy = true) =>
      new InMemoryFileSystemService(
        {
          '/project/pair.config.json': JSON.stringify(pair),
          ...(includeLegacy && { '/project/config.json': JSON.stringify(legacy) }),
          '/project/legacy-knowledge/guide.md': '# Legacy knowledge',
          '/project/explicit.json': JSON.stringify({
            asset_registries: { knowledge: registry('explicit-knowledge') },
            workflowProfiles: { default: 'explicit' },
          }),
        },
        '/module',
        '/project',
      )

    it('retains legacy registries and runtime keys when pair.config.json declares runtime fields only', () => {
      const { config } = loadConfigWithOverrides(fsFor(runtime), {
        projectRoot: '/project',
        skipBaseConfig: true,
      })
      expect(config.asset_registries['knowledge']?.source).toBe('legacy-knowledge')
      expect(config['workflowProfiles']).toEqual(runtime.workflowProfiles)
    })

    it('does not invent registries when no legacy declaration exists', () => {
      const { config } = loadConfigWithOverrides(fsFor(runtime, false), {
        projectRoot: '/project',
        skipBaseConfig: true,
      })
      expect(config.asset_registries).toEqual({})
      expect(config['workflowProfiles']).toEqual(runtime.workflowProfiles)
    })

    it('keeps projectConfigOnly isolated from the unrelated config.json', () => {
      const { config } = loadConfigWithOverrides(fsFor(runtime), {
        projectRoot: '/project',
        skipBaseConfig: true,
        projectConfigOnly: true,
      })
      expect(config.asset_registries).toEqual({})
      expect(config['workflowProfiles']).toEqual(runtime.workflowProfiles)
    })

    it('an explicit pair registry declaration takes precedence over the legacy file', () => {
      const { config } = loadConfigWithOverrides(
        fsFor({ ...runtime, asset_registries: { knowledge: registry('pair-knowledge') } }),
        { projectRoot: '/project', skipBaseConfig: true },
      )
      expect(config.asset_registries['knowledge']?.source).toBe('pair-knowledge')
    })

    it.each([{}, 'malformed'])(
      'declared pair registries %j never fall back to a valid legacy declaration',
      async asset_registries => {
        const fs = fsFor({ ...runtime, asset_registries })
        const { config } = loadConfigWithOverrides(fs, {
          projectRoot: '/project',
          skipBaseConfig: true,
        })
        expect(config.asset_registries['knowledge']).toBeUndefined()
        const { validatePackageStructure } = await import('../commands/package/validators.js')
        const result = await validatePackageStructure(config, '/project', fs, 'source')
        expect(result.valid).toBe(false)
        expect(result.errors.join(' ')).toMatch(/registr/i)
      },
    )

    it('explicit --config remains the last registry and runtime override', () => {
      const { config } = loadConfigWithOverrides(fsFor(runtime), {
        projectRoot: '/project',
        skipBaseConfig: true,
        customConfigPath: '/project/explicit.json',
      })
      expect(config.asset_registries['knowledge']?.source).toBe('explicit-knowledge')
      expect(config['workflowProfiles']).toEqual({ default: 'explicit' })
    })
  })
})
