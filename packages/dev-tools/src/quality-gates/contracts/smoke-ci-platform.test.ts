import { execFileSync } from 'child_process'
import { lstatSync, readFileSync, realpathSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

import { REPO_ROOT } from '../repo-root'
import { assertPlatformCoverage, onlyPreservesNodeTypes } from '../smoke-ci-platform'

type Step = { name?: unknown; run?: unknown; if?: unknown; ['continue-on-error']?: unknown }
type Job = {
  if?: unknown
  permissions?: Record<string, unknown>
  ['runs-on']?: unknown
  steps?: unknown
  strategy?: { ['fail-fast']?: unknown; matrix?: { os?: unknown } }
  ['continue-on-error']?: unknown
  ['timeout-minutes']?: unknown
}
type Workflow = { jobs?: Record<string, Job> }

const workflowText = (): string =>
  readFileSync(join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf-8')
const workflow = (): Workflow => (parse(workflowText()) ?? {}) as Workflow
const smokeJob = (): Job => {
  const job = workflow().jobs?.smoke
  expect(job, 'ci.yml must keep a smoke job').toBeTruthy()
  return job as Job
}
const smokeSteps = (): Step[] => {
  const steps = smokeJob().steps
  expect(Array.isArray(steps), 'smoke job must have steps').toBe(true)
  return steps as Step[]
}

const sourceScenario = (): string =>
  readFileSync(join(REPO_ROOT, 'scripts/smoke-tests/scenarios/source-resolution.sh'), 'utf-8')
const ciTestsList = (): string =>
  readFileSync(join(REPO_ROOT, 'scripts/smoke-tests/lib/ci-tests.sh'), 'utf-8')
const smokeReadme = (): string =>
  readFileSync(join(REPO_ROOT, 'scripts/smoke-tests/README.md'), 'utf-8')

const changedPathsAgainstBase = (base: string): string[] =>
  execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', base], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
  })
    .split('\0')
    .filter(Boolean)
    .sort()

const fileDiffAgainstBase = (base: string, path: string): string =>
  execFileSync(
    'git',
    ['--literal-pathspecs', 'diff', '--no-renames', '--unified=0', base, '--', path],
    {
      cwd: REPO_ROOT,
      encoding: 'utf-8',
    },
  )

function sourceAtBase(base: string, path: string): string | undefined {
  const options = { cwd: REPO_ROOT, encoding: 'utf-8' as const }
  const entry = execFileSync('git', ['--literal-pathspecs', 'ls-tree', base, '--', path], options)
  if (!/^100\d+ blob /.test(entry)) return undefined
  return execFileSync('git', ['show', `${base}:${path}`], options)
}

const fleetValidator = 'apps/pair-cli/src/fleet/protocol/validate.ts'
const resolvePathSource =
  "import { resolve } from 'node:path'\nexport const resolvePath = (path: string) => resolve(path)"

function assertPlatformCoverageForFiles(files: Record<string, string>): void {
  assertPlatformCoverage(
    Object.keys(files),
    path => {
      const additions = files[path].split('\n').map(line => `+${line}`)
      return `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${additions.length} @@\n${additions.join('\n')}\n`
    },
    path => files[path],
  )
}

describe('smoke CI platform coverage (#135)', () => {
  it('AC1/AC2 converts the smoke job to a linux+macOS matrix without weakening the job', () => {
    const job = smokeJob()
    expect(job.strategy?.['fail-fast']).toBe(false)
    expect(job.strategy?.matrix?.os).toEqual(['ubuntu-latest', 'macos-latest'])
    expect(job['runs-on']).toBe('${{ matrix.os }}')
    expect(job.if).toBe("!(startsWith(github.event.head_commit.message, 'chore: release v'))")
    expect(job.permissions).toEqual({ contents: 'read' })
    expect(job['timeout-minutes']).toBe(15)
    expect(job['continue-on-error']).toBeUndefined()

    const runAllSteps = smokeSteps().filter(
      s => s.run === './scripts/smoke-tests/run-all.sh --ci --cleanup',
    )
    expect(runAllSteps).toHaveLength(1)
    expect(
      smokeSteps()
        .map(s => String(s.if ?? ''))
        .join('\n'),
    ).not.toMatch(/runner\.os|macOS|darwin/i)
    expect(JSON.stringify(job)).not.toMatch(/continue-on-error/)
  })

  it('AC3 keeps source-resolution in the CI-safe list and does not carve out macOS', () => {
    const ciTests = ciTestsList()
    expect(ciTests).toMatch(/CI_TESTS=\([\s\S]*"source-resolution\.sh"[\s\S]*\)/)
    expect(ciTests).not.toMatch(/source-resolution\.sh:.*macos/i)
    expect(workflowText()).not.toMatch(
      /runner\.os\s*!=\s*['"]macOS['"]|macos-latest[\s\S]*continue-on-error/,
    )
  })

  it('AC4 adds real-CLI coverage for installing from a relative local source path', () => {
    const scenario = sourceScenario()
    expect(scenario).toContain('OFFLINE_SAFE=true')
    expect(scenario).toMatch(/Test \d+: Install from local directory \(relative path\)/)
    expect(scenario).toMatch(/run_pair install --source "\.\/[^"]+"/)
    expect(scenario).toMatch(/assert_dir "\.pair"/)
  })

  it('AC5 rejects an existing but structurally invalid source directory with a clear message', () => {
    const scenario = sourceScenario()
    expect(scenario).toMatch(/Test \d+: Error on structurally invalid source directory/)
    const invalidBlock = scenario.slice(scenario.indexOf('structurally invalid source directory'))
    expect(invalidBlock).toMatch(/run_pair install --source/)
    expect(invalidBlock).toMatch(/assert_failure/)
    expect(invalidBlock).toMatch(/assert_output_contains/)
  })

  it('AC6 requires a platform-injected unit test when product path handling changes', () => {
    const root = realpathSync(REPO_ROOT)
    const base = execFileSync('git', ['merge-base', 'origin/main', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf-8',
    }).trim()
    assertPlatformCoverage(
      changedPathsAgainstBase(base),
      path => fileDiffAgainstBase(base, path),
      path => {
        const file = join(root, path)
        if (!lstatSync(file, { throwIfNoEntry: false })?.isFile() || realpathSync(file) !== file)
          return undefined
        return readFileSync(file, 'utf-8')
      },
      path => sourceAtBase(base, path),
    )
  })

  it('#878 Gate regression AC: permits platform-independent Fleet protocol changes', () => {
    const source = `import type { FleetEnvelope } from './types'
export const validSequence = (event: FleetEnvelope) => Number.isSafeInteger(event.pairseq)`
    expect(() => assertPlatformCoverageForFiles({ [fleetValidator]: source })).not.toThrow()
  })

  it.each([
    ['Fleet path resolution', fleetValidator, resolvePathSource],
    [
      'Fleet filesystem access',
      fleetValidator,
      "import { realpath } from 'node:fs/promises'\nexport const resolvePath = (path: string) => realpath(path)",
    ],
    [
      'Fleet platform-specific path formatting',
      fleetValidator,
      "export const separator = process.platform === 'win32' ? '\\\\' : '/'",
    ],
    [
      'content-ops path changes',
      'packages/content-ops/src/file-system/path-containment.ts',
      resolvePathSource,
    ],
  ])('#878 Gate regression AC: requires platform-injected tests for %s', (_case, path, source) => {
    expect(() => assertPlatformCoverageForFiles({ [path]: source })).toThrow(
      `product path fixes need platform-injected tests: ${path}`,
    )
  })

  it('#878 Gate regression AC: excludes the guard itself from platform-injected coverage', () => {
    expect(() =>
      assertPlatformCoverageForFiles({
        [fleetValidator]: resolvePathSource,
        'packages/dev-tools/src/quality-gates/contracts/smoke-ci-platform.test.ts':
          'const coveragePattern = /platform.*(?:darwin|linux)/',
      }),
    ).toThrow(`product path fixes need platform-injected tests: ${fleetValidator}`)
  })

  it('#757 AC-2: declaration-only Node references leave platform smoke coverage unchanged', () => {
    const diff = `--- a/path.ts\n+++ b/path.ts\n@@ -0,0 +1,2 @@\n+/// <reference types="node" preserve="true" />\n+\n`
    expect(onlyPreservesNodeTypes(diff)).toBe(true)
    expect(onlyPreservesNodeTypes(diff + '+const path = resolve(input)\n')).toBe(false)
  })

  it('AC7 records macOS cost beside the smoke job and states parallel wall-clock semantics', () => {
    const ci = workflowText()
    const measuredCost = ci.match(/MEASURED COST \(AC7\)[\s\S]*?REVISIT THRESHOLD/)?.[0] ?? ''

    expect(measuredCost).toMatch(
      /ubuntu-latest took \d+m\d+s[\s\S]*Run \d+, job \d+ \(\d{4}-\d{2}-\d{2}\)/,
    )
    expect(measuredCost).toMatch(
      /macos-latest took \d+m\d+s[\s\S]*Run \d+, job \d+ \(\d{4}-\d{2}-\d{2}\)/,
    )
    expect(measuredCost).not.toMatch(/macos-latest is measured by the sibling matrix leg/i)
    expect(measuredCost).toMatch(/matrix legs run in parallel[\s\S]*wall-clock is the slower leg/i)
  })

  it('AC8 documents the CI-safe platforms and the full local suite posture', () => {
    const readme = smokeReadme()
    expect(readme).toMatch(/CI-safe list[\s\S]*ubuntu-latest[\s\S]*macos-latest/i)
    expect(readme).toMatch(/pnpm smoke-tests[\s\S]*full local suite[\s\S]*single-platform/i)
    expect(readme).not.toMatch(/Windows support/i)
  })
})

it('R754-09: the CLI package can resolve its release bundler from a workspace install', () => {
  const version = execFileSync('pnpm', ['exec', 'ncc', 'version'], {
    cwd: join(REPO_ROOT, 'apps/pair-cli'),
    encoding: 'utf8',
  })
  expect(version).toMatch(/0\.45\.0/)
})
