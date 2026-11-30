import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  InMemoryFileSystemService,
  MockHttpClientService,
  buildTestResponse,
  toIncomingMessage,
} from '@pair/content-ops'
import { handleKbInfoCommand } from './handler'

describe('handleKbInfoCommand - version-check mode', () => {
  const cwd = '/project'
  let logSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function capturedOutput(): string {
    return logSpy.mock.calls.map(args => args.join(' ')).join('\n')
  }

  function registryFs(files: Record<string, string> = {}): InMemoryFileSystemService {
    return new InMemoryFileSystemService(
      {
        [`${cwd}/packages/knowledge-hub/package.json`]: JSON.stringify({
          name: '@pair/knowledge-hub',
          version: '1.2.0',
        }),
        [`${cwd}/packages/knowledge-hub/dataset/.keep`]: '',
        ...files,
      },
      cwd,
      cwd,
    )
  }

  it('reports up-to-date when installed matches current registry version (match fixture)', async () => {
    const fsService = registryFs({
      [`${cwd}/.pair/.kb-version.json`]: JSON.stringify({ version: '1.2.0' }),
    })

    const exitCode = await handleKbInfoCommand(
      { command: 'kb-info', mode: 'version-check', json: false },
      fsService,
      { baseTarget: cwd },
    )

    expect(exitCode).toBe(0)
    const output = capturedOutput()
    expect(output).toContain('Up to date')
    expect(output).toContain('1.2.0')
  })

  it('reports drift with a migration URL when installed is older (drift fixture)', async () => {
    const fsService = registryFs({
      [`${cwd}/.pair/.kb-version.json`]: JSON.stringify({ version: '1.1.0' }),
    })

    const exitCode = await handleKbInfoCommand(
      { command: 'kb-info', mode: 'version-check', json: true },
      fsService,
      { baseTarget: cwd },
    )

    expect(exitCode).toBe(0)
    const parsed = JSON.parse(capturedOutput())
    expect(parsed.status).toBe('drift')
    expect(parsed.installed.version).toBe('1.1.0')
    expect(parsed.current.version).toBe('1.2.0')
    expect(parsed.migrationUrl).toContain('v1.1.0-to-v1.2.0')
  })

  it('degrades gracefully for a legacy install with no version metadata (legacy fixture)', async () => {
    const fsService = registryFs()

    const exitCode = await handleKbInfoCommand(
      { command: 'kb-info', mode: 'version-check', json: false },
      fsService,
      { baseTarget: cwd },
    )

    expect(exitCode).toBe(0)
    const output = capturedOutput()
    expect(output).toContain('Unknown installed version')
    expect(output.toLowerCase()).toContain('re-install')
  })

  it('reports current-unavailable when source cannot be resolved (offline fixture)', async () => {
    // No packages/knowledge-hub anywhere — registry resolution fails, simulating
    // a release-mode CLI with no network client and no local dataset.
    const fsService = new InMemoryFileSystemService(
      {
        [`${cwd}/.pair/.kb-version.json`]: JSON.stringify({ version: '1.1.0' }),
      },
      cwd,
      cwd,
    )

    const exitCode = await handleKbInfoCommand(
      { command: 'kb-info', mode: 'version-check', json: false },
      fsService,
      { baseTarget: cwd },
    )

    expect(exitCode).toBe(0)
    const output = capturedOutput()
    expect(output).toContain('Current version unavailable')
    expect(output).toContain('1.1.0')
  })

  it('reports current-unavailable for a remote --source that is unreachable (offline fixture)', async () => {
    const fsService = new InMemoryFileSystemService(
      {
        [`${cwd}/.pair/.kb-version.json`]: JSON.stringify({ version: '1.1.0' }),
      },
      cwd,
      cwd,
    )
    const httpClient = new MockHttpClientService()
    httpClient.setGetError(new Error('network unreachable'))

    const exitCode = await handleKbInfoCommand(
      {
        command: 'kb-info',
        mode: 'version-check',
        json: true,
        source: 'https://mirror.internal/kb.zip',
      },
      fsService,
      { baseTarget: cwd, httpClient },
    )

    expect(exitCode).toBe(0)
    const parsed = JSON.parse(capturedOutput())
    expect(parsed.status).toBe('current-unavailable')
    expect(parsed.current.available).toBe(false)
  })

  it('resolves current version from a reachable remote --source URL', async () => {
    const fsService = new InMemoryFileSystemService(
      {
        [`${cwd}/.pair/.kb-version.json`]: JSON.stringify({ version: '1.2.0' }),
      },
      cwd,
      cwd,
    )
    const httpClient = new MockHttpClientService()
    httpClient.setGetResponses([toIncomingMessage(buildTestResponse(200))])

    const exitCode = await handleKbInfoCommand(
      {
        command: 'kb-info',
        mode: 'version-check',
        json: true,
        source:
          'https://github.com/foomakers/pair/releases/download/v1.2.0/knowledge-base-1.2.0.zip',
      },
      fsService,
      { baseTarget: cwd, httpClient },
    )

    expect(exitCode).toBe(0)
    const parsed = JSON.parse(capturedOutput())
    expect(parsed.status).toBe('up-to-date')
    expect(parsed.current.version).toBe('1.2.0')
    expect(parsed.current.sourceKind).toBe('remote')
  })

  // AC1 requires the git result to be correct in BOTH renderers, so both are exercised here:
  // a branch added to the human formatter on `current.sourceKind` (e.g. printing the migration
  // URL for `registry` only) would otherwise leave the suite green — no other test reaches the
  // human renderer on a git SUCCESS path.
  it('reports drift for a git --source whose clone carries a newer manifest (AC1)', async () => {
    for (const json of [false, true]) {
      logSpy.mockClear()
      const fsService = new InMemoryFileSystemService(
        { [`${cwd}/.pair/.kb-version.json`]: JSON.stringify({ version: '1.1.0' }) },
        cwd,
        cwd,
      )

      const exitCode = await handleKbInfoCommand(
        {
          command: 'kb-info',
          mode: 'version-check',
          json,
          source: 'https://github.com/org/kb.git#v1.2.0',
        },
        fsService,
        {
          baseTarget: cwd,
          gitCloner: async (_source, destDir) => {
            await fsService.writeFile(
              `${destDir}/manifest.json`,
              JSON.stringify({ version: '1.2.0' }),
            )
          },
        },
      )

      expect(exitCode).toBe(0)

      if (json) {
        const parsed = JSON.parse(capturedOutput())
        expect(parsed.status).toBe('drift')
        expect(parsed.current.sourceKind).toBe('git')
        expect(parsed.current.version).toBe('1.2.0')
        expect(parsed.current.available).toBe(true)
        expect(parsed.migrationUrl).toContain('v1.1.0-to-v1.2.0')
      } else {
        const output = capturedOutput()
        expect(output).toContain('Version drift detected')
        expect(output).toContain('1.2.0')
        expect(output).toContain('git')
        expect(output).not.toContain('unavailable')
        expect(output).toContain('v1.1.0-to-v1.2.0')
      }
    }
  })

  it('reports current-unavailable with exit code 0 when a git clone fails (AC3)', async () => {
    const fsService = new InMemoryFileSystemService(
      { [`${cwd}/.pair/.kb-version.json`]: JSON.stringify({ version: '1.1.0' }) },
      cwd,
      cwd,
    )

    const exitCode = await handleKbInfoCommand(
      {
        command: 'kb-info',
        mode: 'version-check',
        json: false,
        source: 'https://github.com/org/kb.git',
      },
      fsService,
      {
        baseTarget: cwd,
        gitCloner: () => {
          throw new Error('git executable not found. Install git to use git repository sources.')
        },
      },
    )

    expect(exitCode).toBe(0)
    const output = capturedOutput()
    expect(output).toContain('Current version unavailable')
    expect(output).toContain('git executable not found')
    expect(output).toContain('1.1.0')
  })

  it('never prints a git credential in human or JSON output (AC4)', async () => {
    const failing = () => {
      throw new Error("fatal: could not read from 'https://ghp_supersecret@github.com/org/kb.git'")
    }

    for (const json of [false, true]) {
      logSpy.mockClear()
      const fsService = new InMemoryFileSystemService(
        { [`${cwd}/.pair/.kb-version.json`]: JSON.stringify({ version: '1.1.0' }) },
        cwd,
        cwd,
      )

      const exitCode = await handleKbInfoCommand(
        {
          command: 'kb-info',
          mode: 'version-check',
          json,
          source: 'https://github.com/org/kb.git',
        },
        fsService,
        { baseTarget: cwd, gitCloner: failing },
      )

      expect(exitCode).toBe(0)
      expect(capturedOutput()).not.toContain('ghp_supersecret')
      expect(capturedOutput()).toContain('***@github.com')
    }
  })
})
