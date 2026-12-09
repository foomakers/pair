import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'
import type { FileSystemService } from '@pair/content-ops'
import {
  engineSkillDeclarations,
  readInstalledSkillNames,
  skillPathsForInstallation,
  skillsLayout,
} from '@pair/workflows/cli'
import type { Config } from '#registry'
import type { EngineDefinition } from './engines'
import { bundledProviderAsset, locateProviderMap, type LocatedProviderMap } from './workflow-source'

interface Binding {
  readonly slot: string
  readonly entryPoint: string
  readonly source: 'invocation' | 'selected map' | 'project adoption' | 'KB default'
}

interface ResolvedPrompt {
  readonly path: string
  readonly text: string
  readonly revision: string
}

export interface ReviewProviders {
  readonly name: string
  readonly file: string
  readonly source: LocatedProviderMap['source']
  readonly bindings: readonly (Binding & {
    readonly installedEntryPoint: string | null
    readonly prompts?: { readonly request?: ResolvedPrompt; readonly result?: ResolvedPrompt }
    readonly native?: {
      readonly inputs: Readonly<Record<string, string>>
      readonly outputs: Readonly<Record<string, string>>
    }
  })[]
}

interface ProviderResolver {
  resolveReviewProviders(
    options: {
      selected: LocatedProviderMap
      defaults: LocatedProviderMap
      adoption: unknown
      invocation?: Record<string, string>
    },
    installedFor: (
      binding: Binding,
      builtInDeclaration: object,
    ) => {
      entryPoint: string
      installedEntryPoint: string
      declaration: unknown
    }[],
    root: string,
    fs: Pick<FileSystemService, 'readFileBytesSync' | 'realpathSync' | 'statSync'>,
  ): ReviewProviders
}

const requireAsset = createRequire(__filename)

function readJson(fs: FileSystemService, path: string): unknown {
  try {
    return fs.existsSync(path) ? (JSON.parse(fs.readFileSync(path)) as unknown) : undefined
  } catch {
    return null
  }
}

function shippedDefaults(fs: FileSystemService, main: string, selected: LocatedProviderMap) {
  if (selected.name === 'default' && selected.source === 'shipped') return selected
  try {
    return locateProviderMap(fs, main, 'default', { shippedOnly: true })
  } catch (cause) {
    throw new Error(
      `Provider map ${JSON.stringify(selected.name)} at ${JSON.stringify(selected.file)}: ${(cause as Error).message}`,
      { cause },
    )
  }
}

type WorkflowProviderContext = { main: string; cwd: string; project: Config }

function reviewProviderInventory(
  fs: FileSystemService,
  { main, cwd, project }: WorkflowProviderContext,
  engine: EngineDefinition,
) {
  const local = readInstalledSkillNames(fs, cwd)
  const installed = local ?? (cwd === main ? undefined : readInstalledSkillNames(fs, main))
  const layout = skillsLayout(project)
  const declarations = engineSkillDeclarations(
    fs,
    path => fs.existsSync(path) && fs.statSync(path).isFile(),
    cwd,
    {
      config: project,
      engine: engine.id,
      runner: engine,
    },
  )
  return {
    root: local === undefined && installed !== undefined ? main : cwd,
    installedFor(binding: Binding, builtIn: object) {
      const { entryPoint, slot } = binding
      const skill = slot.slice('review.'.length)
      const alias = installed?.skills[skill]
      const canonical = `pair-capability-${skill}`
      const installedPaths = new Set(skillPathsForInstallation(cwd, [layout], canonical, installed))
      const identities = new Set([entryPoint])
      if (entryPoint === canonical) {
        for (const path of installedPaths) identities.add(basename(path))
      }
      return [...identities].flatMap(installedEntryPoint =>
        declarations(installedEntryPoint).flatMap(({ file, declaration }) => {
          const insideInstall =
            (entryPoint === canonical || entryPoint === alias) && installedPaths.has(dirname(file))
          if (declaration === undefined && !insideInstall && binding.source === 'KB default')
            return []
          return [
            {
              entryPoint,
              installedEntryPoint,
              declaration: declaration === undefined && insideInstall ? builtIn : declaration,
            },
          ]
        }),
      )
    },
  }
}

export function resolveWorkflowReviewProviders(
  fs: FileSystemService,
  context: WorkflowProviderContext,
  engine: EngineDefinition,
  { name, couplingProvider }: { name: string; couplingProvider?: string | undefined },
): ReviewProviders {
  const { main } = context
  const selected = locateProviderMap(fs, main, name)
  const defaults = shippedDefaults(fs, main, selected)
  const adoption = readJson(fs, join(main, '.pair/adoption/tech/capability-bindings.json'))
  const invocation =
    couplingProvider === undefined ? undefined : { 'review.assess-coupling': couplingProvider }
  const { installedFor, root } = reviewProviderInventory(fs, context, engine)
  const { resolveReviewProviders } = requireAsset(
    bundledProviderAsset(fs, 'capability-provider.mjs') ??
      '@pair/knowledge-hub/dataset/.pair/knowledge/assets/capability-provider.mjs',
  ) as ProviderResolver
  return resolveReviewProviders(
    { selected, defaults, adoption, ...(invocation && { invocation }) },
    installedFor,
    root,
    fs,
  )
}
