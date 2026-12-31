import { posix } from 'node:path'

// #696 AC-6: the workflow core launches nothing, uses no git and never imports a host adapter.
const ALLOWED = new Set(['yaml', 'node:crypto', 'node:path'])
const HOST_ADAPTER = /^(?:cli|worktree)(?:\/|$)/

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g

function allowSupervisorImports(path: string, isTest: boolean, allowed: Set<string>): void {
  if (!path.startsWith('cli/supervisor/')) return
  for (const dependency of [
    'node:fs/promises',
    'node:net',
    'node:os',
    'node:readline',
    '@modelcontextprotocol/sdk/server/index.js',
    '@modelcontextprotocol/sdk/server/stdio.js',
    '@modelcontextprotocol/sdk/types.js',
  ])
    allowed.add(dependency)
  if (isTest) {
    allowed.add('@modelcontextprotocol/sdk/client/index.js')
    allowed.add('@modelcontextprotocol/sdk/client/stdio.js')
  }
}

/** Every import of `source` (a file at `path`, relative to `src/`) the boundary forbids. */
function forbiddenImports(path: string, source: string): string[] {
  const isTest = path.endsWith('.test.ts')
  const isHost = HOST_ADAPTER.test(path)
  const allowed = new Set(ALLOWED)
  if (isTest) allowed.add('vitest')
  if (isHost) allowed.add('node:fs')
  allowSupervisorImports(path, isTest, allowed)
  if (['cli/card-lock.ts', 'cli/lock-holder.ts', 'cli/run-lock.ts'].includes(path))
    allowed.add('node:os')
  if (path === 'cli/session-files.ts') allowed.add('node:fs/promises')
  if (['cli/workflow.ts', 'cli/telemetry-command.ts'].includes(path)) allowed.add('node:util')
  if (['cli/engine-skill-probe.ts', 'cli/telemetry-inventory.ts'].includes(path))
    allowed.add('adm-zip')
  if (path === 'cli/opencode-skill-paths.ts') allowed.add('jsonc-parser')
  if (['factory/index.ts', 'factory/schedule.ts'].includes(path)) allowed.add('croner')
  if (path.startsWith('worktree/')) allowed.add('node:child_process')
  return [...source.matchAll(SPECIFIER)]
    .map(match => match[1] as string)
    .filter(specifier => {
      // A test may read a published page as text, to prove it is not stale.
      if (isTest && /\.(md|mdx|yaml)\?raw$/.test(specifier)) return false
      // The standalone host embeds the installer's data. The core remains independent.
      if (
        path === 'cli/session-project.ts' &&
        specifier === '../../../../apps/pair-cli/config.json'
      )
        return false
      if (specifier.startsWith('.')) {
        const target = posix.normalize(posix.join(posix.dirname(path), specifier))
        return target.startsWith('..') || (!isHost && HOST_ADAPTER.test(target))
      }
      return !allowed.has(specifier)
    })
}

describe('workflow core boundary (#696 AC-6)', () => {
  it.each([
    ["import { spawn } from 'node:child_process'", 'node:child_process'],
    ["import { execFileSync } from 'child_process'", 'child_process'],
    ["const cp = require('child_process')", 'child_process'],
    ["const cp = await import('node:child_process')", 'node:child_process'],
    ["import git from 'simple-git'", 'simple-git'],
    ["import { Octokit } from '@octokit/rest'", '@octokit/rest'],
    ["import { ENGINES } from '@pair/pair-cli'", '@pair/pair-cli'],
    [
      "import { ENGINES } from '../../../apps/pair-cli/src/commands/run/engines'",
      '../../../apps/pair-cli/src/commands/run/engines',
    ],
    ["import { readFileSync } from 'node:fs'", 'node:fs'],
    ["import { prepareWorktree } from '../worktree'", '../worktree'],
    ["const host = await import('../cli/index')", '../cli/index'],
  ])('refuses %s', (source, specifier) => {
    expect(forbiddenImports('engine/index.ts', source)).toEqual([specifier])
  })

  it('accepts the package own modules and its declared dependencies', () => {
    const source = "import { parseDocument } from 'yaml'\nimport { kindByName } from '../kinds'"
    expect(forbiddenImports('validate/index.ts', source)).toEqual([])
  })

  it('allows only the worktree adapter to import Git process support', () => {
    const source = "import { spawnSync } from 'node:child_process'"
    expect(forbiddenImports('worktree/index.ts', source)).toEqual([])
    expect(forbiddenImports('cli/index.ts', source)).toEqual(['node:child_process'])
  })

  it('allows only the CLI lock adapters to import the host OS module', () => {
    const source = "import { hostname } from 'node:os'"
    expect(forbiddenImports('engine/index.ts', source)).toEqual(['node:os'])
    expect(forbiddenImports('worktree/index.ts', source)).toEqual(['node:os'])
    expect(forbiddenImports('cli/index.ts', source)).toEqual(['node:os'])
    expect(forbiddenImports('cli/run-lock.ts', source)).toEqual([])
  })

  it('lets a test, and only a test, read a published page as text', () => {
    const source = "import page from '../../../knowledge-hub/dataset/x.md?raw'"
    expect(forbiddenImports('kinds/reference.test.ts', source)).toEqual([])
    expect(forbiddenImports('kinds/reference.ts', source)).toEqual([
      '../../../knowledge-hub/dataset/x.md?raw',
    ])
  })

  it('holds on every source file of the package', () => {
    const sources = import.meta.glob('../../src/**/*.ts', {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>
    const violations = Object.entries(sources).flatMap(([path, source]) =>
      forbiddenImports(path.replace(/^\.\.\/\.\.\/src\//, ''), source).map(
        found => `${path}: ${found}`,
      ),
    )
    expect(Object.keys(sources)).toContain('../../src/index.ts')
    expect(violations).toEqual([])
  })

  it('keeps the YAML parser at the edge: scheduling, next and record read a plan (#847 AC-1)', () => {
    const sources = import.meta.glob(['../../src/engine/*.ts', '../../src/host/*.ts'], {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>
    const offenders = Object.entries(sources)
      .filter(([path]) => !path.endsWith('.test.ts') && !path.endsWith('/plan-source.ts'))
      .filter(([, source]) => /from '(?:\.\.\/grammar\/parse|yaml)'/.test(source))
      .map(([path]) => path)
    expect(Object.keys(sources).length).toBeGreaterThan(10)
    expect(offenders).toEqual([])
  })
})
