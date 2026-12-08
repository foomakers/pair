import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { FileSystemService } from '@pair/content-ops'
import { engineSkillDeclarations } from '@pair/workflows/cli'
import type { Config } from '#registry'
import type { EngineDefinition } from './engines'
import { bundledProviderAsset, locateProviderMap, type LocatedProviderMap } from './workflow-source'

interface Binding {
  readonly slot: string
  readonly entryPoint: string
  readonly source: 'invocation' | 'selected map' | 'project adoption' | 'KB default'
}

export interface ReviewProviders {
  readonly name: string
  readonly file: string
  readonly bindings: readonly (Binding & { readonly installedEntryPoint: string | null })[]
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

function installation(fs: FileSystemService, root: string) {
  const manifest = readJson(fs, join(root, '.pair/.skill-name-map.json')) as
    | {
        version?: unknown
        skills?: Record<string, unknown>
        targets?: unknown
      }
    | null
    | undefined
  if (manifest?.version !== 1) return undefined
  return {
    names: manifest.skills ?? {},
    targets: Array.isArray(manifest.targets)
      ? manifest.targets.filter((path): path is string => typeof path === 'string')
      : [],
    root,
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
  const installed = installation(fs, cwd) ?? installation(fs, main)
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
    root: installed?.root ?? cwd,
    installedFor(binding: Binding, builtIn: object) {
      const { entryPoint, slot } = binding
      const alias = installed?.names[slot.slice('review.'.length)]
      const canonical = `pair-capability-${slot.slice('review.'.length)}`
      const identities = new Set([entryPoint])
      if (entryPoint === canonical && typeof alias === 'string') identities.add(alias)
      return [...identities].flatMap(installedEntryPoint =>
        declarations(installedEntryPoint).flatMap(({ file, declaration }) => {
          const directory = dirname(file)
          const insideInstall =
            installedEntryPoint === alias &&
            installed?.targets.some(target => directory === join(cwd, target, installedEntryPoint))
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
  )
}
