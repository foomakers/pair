import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import AdmZip from 'adm-zip'
import { parse as parseYaml } from 'yaml'
import type { RunFiles } from '../engine'
import { claudeSessionLaunch } from '../worktree/claude-session-launch'
import { inventoryRequest } from '../worktree/inventory-process'
import { isPlainObject } from './project-config'
import { skillPaths, skillsLayout } from './skill-paths'
import { openCodeSkillFiles, type SkillFiles } from './opencode-skill-paths'

export type EngineSkillFiles = SkillFiles & { readFileBytesSync(path: string): Buffer }
type ClaudeSkillFiles = Pick<SkillFiles, 'readFileSync'> & {
  check(path: string): boolean
  skillDirectories(path: string): readonly string[]
}
const claudeManifest = '.claude-plugin/plugin.json'

interface SkillMatch {
  readonly file: string
  readonly read: (path: string) => string
  readonly exists: (path: string) => boolean
}

const skillMatches = (
  fs: Pick<SkillFiles, 'readFileSync'>,
  check: (path: string) => boolean,
  paths: readonly string[],
): SkillMatch[] =>
  paths.filter(check).map(file => ({ file, read: path => fs.readFileSync(path), exists: check }))

const localMatches = (
  fs: Pick<SkillFiles, 'readFileSync'>,
  check: (path: string) => boolean,
  name: string,
  {
    root,
    targets,
    prefix,
  }: { root: string; targets: readonly string[]; prefix?: string | undefined },
) =>
  skillMatches(
    fs,
    check,
    skillPaths(root, targets, prefix, name).map(dir => join(dir, 'SKILL.md')),
  )

const distinctMatches = (matches: SkillMatch[]): SkillMatch[] => [
  ...new Map(matches.map(match => [match.file, match])).values(),
]

function claudeManifestSkillPaths(fs: Pick<RunFiles, 'readFileSync'>, root: string): string[] {
  const skills = readJson(fs, join(root, claudeManifest))['skills']
  const paths: unknown[] = Array.isArray(skills) ? skills : [skills]
  return paths.filter(
    (path): path is string =>
      typeof path === 'string' &&
      (path === '.' || path.startsWith('./')) &&
      !path.split(/[/\\]/).includes('..'),
  )
}

function claudePluginMatches(fs: ClaudeSkillFiles, root: string, name: string): SkillMatch[] {
  const childSkills = (directory: string) => claudeNamedSkillFiles(fs, directory, name)
  return skillMatches(fs, fs.check, [
    ...new Set([
      ...childSkills(join(root, 'skills')),
      ...claudeManifestSkillPaths(fs, root).flatMap(path => {
        const directory = resolve(root, path)
        const file = join(directory, 'SKILL.md')
        return fs.check(file)
          ? (claudeSkillName(fs, file) ?? basename(directory)) === name
            ? [file]
            : []
          : childSkills(directory)
      }),
    ]),
  ])
}

function resolveClaudePath(root: string | undefined, path: string): string | undefined {
  return root !== undefined || isAbsolute(path) ? resolve(root ?? '', path) : undefined
}

function claudePluginDirs(root: string | undefined, args: readonly string[]): string[] {
  return args.flatMap((arg, index) => {
    const path = arg === '--plugin-dir' ? args[index + 1] : /^--plugin-dir=(.+)$/.exec(arg)?.[1]
    const directory = path && resolveClaudePath(root, path)
    return directory ? [directory] : []
  })
}

function claudeOptions(args: readonly string[]): readonly string[] {
  const end = args.indexOf('--')
  return end < 0 ? args : args.slice(0, end)
}

function claudePluginSource(fs: ClaudeSkillFiles, root: string, fallbackName = basename(root)) {
  const name = readJson(fs, join(root, claudeManifest))['name'] ?? fallbackName
  return (plugin: string, skill: string) =>
    plugin === name ? claudePluginMatches(fs, root, skill) : []
}

function claudeZipSource(fs: EngineSkillFiles, archive: string) {
  // Read entries in place. Validation never extracts a plugin or starts its hooks.
  const zip = new AdmZip(fs.readFileBytesSync(archive))
  const entries = zip.getEntries()
  const top = new Set(entries.map(entry => entry.entryName.split('/')[0]!))
  const [only] = top
  const wrapped =
    only !== undefined && top.size === 1 && !['.claude-plugin', 'skills'].includes(only)
  const root = wrapped ? join(archive, only) : archive
  const entryPath = (file: string) => relative(archive, file).split(sep).join('/')
  const entryAt = (file: string) => zip.getEntry(entryPath(file))
  const readFileSync = (file: string) => {
    const entry = entryAt(file)
    // Bound decompression of the manifest and skill metadata.
    return entry && !entry.isDirectory && entry.header.size <= 1024 * 1024
      ? entry.getData().toString('utf8')
      : ''
  }
  const skillDirectories = (directory: string) => {
    const path = entryPath(directory)
    const prefix = path ? `${path}/` : ''
    return entries.flatMap(({ entryName }) => {
      if (!entryName.startsWith(prefix)) return []
      const [name, file, ...rest] = entryName.slice(prefix.length).split('/')
      return name && file === 'SKILL.md' && rest.length === 0 ? [name] : []
    })
  }
  const check = (file: string) => entryAt(file)?.isDirectory === false
  return claudePluginSource(
    { check, readFileSync, skillDirectories },
    root,
    basename(archive, '.zip'),
  )
}

function claudeRunnerSources(fs: EngineSkillFiles, skills: ClaudeSkillFiles, path: string) {
  try {
    if (path.endsWith('.zip') && skills.check(path)) return [claudeZipSource(fs, path)]
    const direct = claudePluginSource(skills, path)
    if (skills.check(join(path, claudeManifest))) return [direct]
    const children = fs.readdirSync(path)
    if (children.some(entry => ['skills', 'commands', 'agents', 'hooks'].includes(entry.name)))
      return [direct]
    return children.flatMap(entry => {
      const child = join(path, entry.name)
      return skills.check(join(child, claudeManifest)) ? [claudePluginSource(skills, child)] : []
    })
  } catch {
    return []
  }
}

function claudeMode(args: readonly string[]) {
  const enabled = (key: string) => /^(1|true)$/i.test(process.env[key] ?? '')
  if (
    enabled('CLAUDE_CODE_SAFE_MODE') ||
    args.includes('--safe-mode') ||
    args.includes('--disable-slash-commands')
  )
    return 'disabled'
  return enabled('CLAUDE_CODE_SIMPLE') || args.includes('--bare') ? 'bare' : 'default'
}

function claudeOption(args: readonly string[], flag: string): string | undefined {
  let value: string | undefined
  for (const [index, arg] of args.entries()) {
    if (arg === flag) value = args[index + 1]
    else if (arg.startsWith(`${flag}=`)) value = arg.slice(flag.length + 1)
  }
  return value
}

function claudeAddedDirectories(root: string | undefined, args: readonly string[]): string[] {
  const directories: string[] = []
  let readingDirectories = false
  for (const arg of args) {
    if (arg.startsWith('-')) {
      readingDirectories = arg === '--add-dir'
      const directory = /^--add-dir=(.+)$/.exec(arg)?.[1]
      if (directory) directories.push(directory)
    } else if (readingDirectories && arg) {
      directories.push(arg)
    }
  }
  return directories.map(path => resolveClaudePath(root, path)).filter(path => path !== undefined)
}

function claudeSkillName(fs: Pick<SkillFiles, 'readFileSync'>, file: string): string | undefined {
  try {
    const text = fs.readFileSync(file)
    const frontmatter = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1]
    if (frontmatter === undefined) return undefined
    const metadata: unknown = parseYaml(frontmatter)
    return isPlainObject(metadata) && typeof metadata['name'] === 'string'
      ? metadata['name']
      : undefined
  } catch {
    return undefined
  }
}

function claudeNamedSkillFiles(fs: ClaudeSkillFiles, directory: string, name: string): string[] {
  const direct = join(directory, name, 'SKILL.md')
  try {
    return fs.skillDirectories(directory).flatMap(child => {
      const file = join(directory, child, 'SKILL.md')
      return !child.startsWith('.') && (file === direct || claudeSkillName(fs, file) === name)
        ? [file]
        : []
    })
  } catch {
    return fs.check(direct) ? [direct] : []
  }
}

function claudePluginSkill(
  fs: ClaudeSkillFiles,
  {
    configDir,
    root,
    sources,
    override,
  }: { configDir: string; root: string; sources: readonly string[]; override: string | undefined },
  { plugin, skill }: { plugin: string; skill: string },
): SkillMatch[] {
  const settings = [
    ['user', join(configDir, 'settings.json')],
    ['project', join(root, '.claude/settings.json')],
    ['local', join(root, '.claude/settings.local.json')],
  ] as const
  const layers = settings
    .filter(([source]) => sources.includes(source))
    .map(([, path]) => readJson(fs, path))
  if (override) {
    layers.push(
      override.trimStart().startsWith('{') ? parseJsonObject(override) : readJson(fs, override),
    )
  }
  const enabled = Object.assign({}, ...layers.map(layer => layer['enabledPlugins'] ?? {}))
  const installed = readJson(fs, join(configDir, 'plugins/installed_plugins.json'))['plugins'] as
    | Record<string, { installPath?: string; scope?: string; projectPath?: string }[]>
    | undefined
  return Object.entries(enabled).flatMap(([id, active]) => {
    if (active !== true || id.split('@')[0] !== plugin) return []
    const entries = installed?.[id]
    if (!Array.isArray(entries)) return []
    return entries.flatMap(entry =>
      ((entry.scope !== 'project' && entry.scope !== 'local') || entry.projectPath === root) &&
      typeof entry.installPath === 'string'
        ? claudePluginMatches(fs, entry.installPath, skill)
        : [],
    )
  })
}

function claudePluginProbe(
  fs: EngineSkillFiles,
  skills: ClaudeSkillFiles,
  root: string,
  {
    args,
    configDir,
    settings,
    launchDir,
  }: {
    args: readonly string[]
    configDir: string | undefined
    settings: readonly string[]
    launchDir: string | undefined
  },
) {
  const setting = claudeOption(args, '--settings')
  const override = setting?.trimStart().startsWith('{')
    ? setting
    : setting && resolveClaudePath(launchDir, setting)
  let sources: ReturnType<typeof claudeRunnerSources> | undefined
  return (plugin: string, skill: string) => {
    sources ??= claudePluginDirs(launchDir, args).flatMap(path =>
      claudeRunnerSources(fs, skills, path),
    )
    return distinctMatches([
      ...sources.flatMap(source => source(plugin, skill)),
      ...(configDir === undefined
        ? []
        : claudePluginSkill(
            skills,
            { root, configDir, sources: settings, override },
            { plugin, skill },
          )),
    ])
  }
}

function claudeDiskSkills(fs: SkillFiles, check: ClaudeSkillFiles['check']): ClaudeSkillFiles {
  return {
    check,
    readFileSync: file => fs.readFileSync(file),
    skillDirectories: path =>
      fs
        .readdirSync(path)
        .flatMap(entry => (entry.isDirectory() || entry.isSymbolicLink() ? [entry.name] : [])),
  }
}

type ClaudeSkillOptions = {
  root: string
  home: string | undefined
  prefix: string | undefined
  runnerArgs?: readonly string[] | undefined
  activeSession: boolean
}

function claudeLaunchOptions(
  fs: SkillFiles,
  { root, home, runnerArgs = [], activeSession }: ClaudeSkillOptions,
) {
  const launch = activeSession ? claudeSessionLaunch(fs) : undefined
  const args = claudeOptions(launch?.args ?? runnerArgs)
  const mode = claudeMode(args)
  if (mode === 'disabled') return undefined
  // Launch options use Claude's directory. Project skills still follow the workflow worktree.
  const launchDir = launch ? launch.directory() : root
  const configured = process.env['CLAUDE_CONFIG_DIR']
  const configDir = configured
    ? resolveClaudePath(launchDir, configured)
    : home
      ? join(home, '.claude')
      : undefined
  const settings = (claudeOption(args, '--setting-sources') ?? 'user,project,local')
    .split(',')
    .map(source => source.trim())
  return { args, mode, launchDir, configDir, settings }
}

function claudeSkills(
  fs: EngineSkillFiles,
  check: (path: string) => boolean,
  options: ClaudeSkillOptions,
) {
  const launch = claudeLaunchOptions(fs, options)
  if (launch === undefined) return () => []
  const { args, mode, launchDir, configDir, settings } = launch
  const { root, prefix } = options
  const projectSkills = settings.includes('project')
  const projectDirs = projectSkills ? claudeAddedDirectories(launchDir, args) : []
  if (mode === 'default' && projectSkills) projectDirs.unshift(root)
  const userDir = mode === 'default' && settings.includes('user') ? configDir : undefined
  const skills = claudeDiskSkills(fs, check)
  const pluginSkill = claudePluginProbe(fs, skills, root, {
    args,
    configDir: mode === 'default' ? configDir : undefined,
    settings,
    launchDir,
  })
  const directories = projectDirs.map(dir => join(dir, '.claude/skills'))
  if (userDir !== undefined) directories.push(join(userDir, 'skills'))
  return (name: string) => {
    const match = /^([\w-]+):([\w-]+)$/.exec(name)
    if (match) return pluginSkill(match[1]!, match[2]!)
    return distinctMatches([
      ...projectDirs.flatMap(root =>
        localMatches(fs, check, name, { root, targets: ['.claude/skills'], prefix }),
      ),
      ...skillMatches(
        fs,
        check,
        directories.flatMap(dir => claudeNamedSkillFiles(skills, dir, name)),
      ),
    ])
  }
}

function readJson(fs: Pick<RunFiles, 'readFileSync'>, path: string): Record<string, unknown> {
  try {
    return parseJsonObject(fs.readFileSync(path))
  } catch {
    return {}
  }
}

function parseJsonObject(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text)
    return isPlainObject(value) ? value : {}
  } catch {
    return {}
  }
}

function piPackageDirectory(base: string, source: string): string | undefined {
  if (source.startsWith('.') || isAbsolute(source)) return resolve(base, source)
  if (source.startsWith('npm:'))
    return join(base, 'npm/node_modules', source.slice(4).replace(/(?<!^)@[^/]*$/, ''))
  if (source.startsWith('git:')) return join(base, 'git', source.slice(4))
  return undefined
}

function piPackageSkill(
  fs: Pick<RunFiles, 'readFileSync'>,
  check: (path: string) => boolean,
  { root, home }: { root: string; home: string | undefined },
  name: string,
): SkillMatch[] {
  const settings = [
    join(root, '.pi/settings.json'),
    ...(home ? [join(home, '.pi/agent/settings.json')] : []),
  ]
  return settings.flatMap(file => {
    const packages = readJson(fs, file)['packages']
    if (!Array.isArray(packages)) return []
    return packages.flatMap((entry: unknown) => {
      const source =
        typeof entry === 'string' ? entry : (entry as Record<string, unknown> | null)?.['source']
      const selector =
        typeof entry === 'object' && entry !== null
          ? (entry as Record<string, unknown>)['skills']
          : undefined
      if (Array.isArray(selector) && selector.length === 0) return []
      if (typeof source !== 'string') return []
      const directory = piPackageDirectory(resolve(file, '..'), source)
      return directory === undefined
        ? []
        : localMatches(fs, check, name, { root: directory, targets: ['skills'] })
    })
  })
}

function codexPluginEnabled(
  fs: Pick<RunFiles, 'readFileSync'>,
  files: string[],
  id: string,
): boolean {
  let enabled = false
  for (const file of files) {
    let config: string
    try {
      config = fs.readFileSync(file)
    } catch {
      continue
    }
    let section = ''
    for (const line of config.split(/\r?\n/)) {
      const header = /^\s*\[plugins\."([^"\n]+)"\]\s*(?:#.*)?$/.exec(line)
      if (header) {
        section = header[1]!
        continue
      }
      if (/^\s*\[/.test(line)) {
        section = ''
        continue
      }
      const value = /^\s*enabled\s*=\s*(true|false)\s*(?:#.*)?$/.exec(line)
      if (section === id && value) enabled = value[1] === 'true'
    }
  }
  return enabled
}

function codexCacheVersion(
  fs: Pick<RunFiles, 'readFileSync'>,
  root: string,
  sourcePath: unknown,
): string {
  if (typeof sourcePath !== 'string') return 'local'
  const version = readJson(fs, join(root, sourcePath, '.codex-plugin/plugin.json'))['version']
  return typeof version === 'string' ? version : 'local'
}

function codexPluginSkill(
  fs: Pick<RunFiles, 'readFileSync'>,
  check: (path: string) => boolean,
  { root, home }: { root: string; home: string },
  name: string,
): SkillMatch[] {
  const match = /^([\w-]+):([\w-]+)$/.exec(name)
  if (!match) return []
  const marketplace = readJson(fs, join(root, '.agents/plugins/marketplace.json'))
  if (typeof marketplace['name'] !== 'string' || !Array.isArray(marketplace['plugins'])) return []
  const plugin = marketplace['plugins'].find(
    (item: Record<string, unknown>) => item['name'] === match[1],
  )
  if (!plugin || plugin['source']?.['source'] !== 'local') return []
  const id = `${match[1]}@${marketplace['name']}`
  const enabled = codexPluginEnabled(
    fs,
    [join(home, '.codex/config.toml'), join(root, '.codex/config.toml')],
    id,
  )
  const version = codexCacheVersion(fs, root, plugin['source']?.['path'])
  const cache = join(home, '.codex/plugins/cache', marketplace['name'], match[1]!, version)
  return enabled ? localMatches(fs, check, match[2]!, { root: cache, targets: ['skills'] }) : []
}

function packageSkill(
  fs: Pick<RunFiles, 'readFileSync'>,
  check: (path: string) => boolean,
  context: { root: string; home: string | undefined; engine: string },
  name: string,
): SkillMatch[] {
  const { root, home, engine } = context
  if (engine === 'pi') return piPackageSkill(fs, check, { root, home }, name)
  if (!home) return []
  if (engine === 'codex') return codexPluginSkill(fs, check, { root, home }, name)
  return []
}

type SkillRunner = { command: string; runnerArgs?: readonly string[] | undefined }

type NativeSkill = { name: string; path?: string | undefined }

function codexSkills(root: string, runner: SkillRunner): NativeSkill[] | undefined {
  const reply = inventoryRequest(
    root,
    runner.command,
    [...(runner.runnerArgs ?? []), 'app-server', '--listen', 'stdio://'],
    [
      { id: 1, method: 'initialize', params: { clientInfo: { name: 'pair', version: '1' } } },
      { method: 'initialized' },
      { id: 2, method: 'skills/list', params: { cwds: [root] } },
    ],
  )
  const result = isPlainObject(reply) ? reply['result'] : undefined
  const data = isPlainObject(result) ? result['data'] : undefined
  if (!Array.isArray(data)) return undefined
  return data.flatMap(entry => {
    const skills = isPlainObject(entry) ? entry['skills'] : undefined
    return Array.isArray(skills)
      ? skills.flatMap(skill =>
          isPlainObject(skill) && skill['enabled'] === true && typeof skill['name'] === 'string'
            ? [
                {
                  name: skill['name'],
                  path: typeof skill['path'] === 'string' ? skill['path'] : undefined,
                },
              ]
            : [],
        )
      : []
  })
}

function piSkills(root: string, runner: SkillRunner): NativeSkill[] | undefined {
  const reply = inventoryRequest(
    root,
    runner.command,
    [...(runner.runnerArgs ?? []), '--offline', '--mode', 'rpc', '--no-session', '--no-extensions'],
    [{ id: 'skills', type: 'get_commands' }],
  )
  if (!isPlainObject(reply) || reply['type'] !== 'response' || reply['success'] !== true)
    return undefined
  const data = reply['data']
  const commands = isPlainObject(data) ? data['commands'] : undefined
  if (!Array.isArray(commands)) return undefined
  return commands.flatMap(command => {
    if (!isPlainObject(command) || command['source'] !== 'skill') return []
    const name = command['name']
    return typeof name === 'string' && name.startsWith('skill:')
      ? [
          {
            name: name.slice(6),
            path: typeof command['path'] === 'string' ? command['path'] : undefined,
          },
        ]
      : []
  })
}

function cachedNativeSkill(
  root: string,
  engine: string,
  runner: SkillRunner = { command: engine },
) {
  const list = engine === 'codex' ? codexSkills : engine === 'pi' ? piSkills : undefined
  let inventory: NativeSkill[] | undefined | null = null
  return (name: string) => {
    if (inventory === null) inventory = list?.(root, runner)
    return inventory?.filter(skill => skill.name === name)
  }
}

const skillDirectories = new Map<string, [string[], string[]]>([
  ['codex', [['.agents/skills'], ['.agents/skills']]],
  [
    'pi',
    [
      ['.pi/skills', '.agents/skills'],
      ['.pi/agent/skills', '.agents/skills'],
    ],
  ],
])

type EngineSkillOptions = {
  config: unknown
  exact?: boolean
  engine?: string | undefined
  runner?: SkillRunner | undefined
  activeClaudeSession?: boolean
}

function engineSkills(
  fs: EngineSkillFiles,
  check: (path: string) => boolean,
  projectRoot: string,
  { config, exact = true, engine, runner, activeClaudeSession = false }: EngineSkillOptions,
) {
  const layout = skillsLayout(config)
  const prefix = exact ? undefined : layout.prefix
  if (engine === undefined)
    return (name: string) =>
      localMatches(fs, check, name, { root: projectRoot, targets: layout.targets, prefix })
  const home = process.env['HOME']
  if (engine === 'claude')
    return claudeSkills(fs, check, {
      root: projectRoot,
      home,
      prefix,
      runnerArgs: runner?.runnerArgs,
      activeSession: activeClaudeSession,
    })
  if (engine === 'opencode') {
    let files: Map<string, string[]> | undefined
    return (name: string) =>
      skillMatches(fs, check, (files ??= openCodeSkillFiles(fs, projectRoot, home)).get(name) ?? [])
  }
  return nativeEngineSkillMatches(fs, check, projectRoot, { engine, home, prefix, runner })
}

function nativeEngineSkillMatches(
  fs: EngineSkillFiles,
  check: (path: string) => boolean,
  projectRoot: string,
  {
    engine,
    home,
    prefix,
    runner,
  }: {
    engine: string
    home: string | undefined
    prefix: string | undefined
    runner: SkillRunner | undefined
  },
) {
  const directories = skillDirectories.get(engine)
  if (!directories) return () => []
  const [project, global] = directories
  const nativeSkill = cachedNativeSkill(projectRoot, engine, runner)
  return (name: string) => {
    // A successful native inventory includes selectors and disabled skills that paths cannot infer.
    const native = nativeSkill(name)
    if (native?.length === 0) return []
    const nativeFiles = native?.flatMap(skill => (skill.path === undefined ? [] : [skill.path]))
    if (nativeFiles?.length) {
      // The inventory is authoritative even when a listed skill's files cannot be read.
      return nativeFiles.map<SkillMatch>(file => ({
        file,
        read: path => fs.readFileSync(path),
        exists: check,
      }))
    }
    const matches = distinctMatches([
      ...localMatches(fs, check, name, { root: projectRoot, targets: project, prefix }),
      ...(home ? localMatches(fs, check, name, { root: home, targets: global }) : []),
      ...packageSkill(fs, check, { root: projectRoot, home, engine }, name),
    ])
    // Keep an inventory match with no known file so provider validation reports the missing declaration.
    return matches.length || native === undefined
      ? matches
      : native.map(() => ({ file: '', read: () => '', exists: () => false }))
  }
}

export function engineSkillProbe(
  fs: EngineSkillFiles,
  check: (path: string) => boolean,
  root: string,
  options: EngineSkillOptions,
): (name: string) => boolean {
  const skills = engineSkills(fs, check, root, options)
  return name => skills(name).length > 0
}

/** Read neighboring declarations from each enabled match, including entries without a declaration. */
export function engineSkillDeclarations(
  fs: EngineSkillFiles,
  check: (path: string) => boolean,
  root: string,
  options: EngineSkillOptions,
) {
  const skills = engineSkills(fs, check, root, options)
  return (name: string) =>
    skills(name).map(({ file, read, exists }) => {
      const path = join(dirname(file), 'capability-provider.json')
      let declaration: unknown
      try {
        if (file && exists(path)) declaration = JSON.parse(read(path)) as unknown
      } catch {
        declaration = null
      }
      return { file, declaration }
    })
}
