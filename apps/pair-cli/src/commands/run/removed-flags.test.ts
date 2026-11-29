import { InMemoryFileSystemService } from '@pair/content-ops'
import { afterEach, expect, it, vi } from 'vitest'
import { runCli } from '../../cli'

afterEach(() => vi.restoreAllMocks())

it.each([
  ['--profile', 'old', '--config'],
  ['--workflow-config', 'old.json', '--config'],
  ['--preset', 'full', 'workflow'],
  ['--until', 'merged', 'workflow'],
  ['--prepare', 'hold-never', 'full'],
  ['--merge', 'hold-always', 'approval'],
  ['--rounds', '3', 'loop.max'],
  ['--pr', '14', 'review-fix'],
  ['--card-tags', 'risk:red', 'live card labels'],
  ['--eligibility-filter', 'risk:red', '--filter'],
  ['--approve-ineligible', '', '--filter'],
  ['--run-snapshot', 'old.json', '--run-id'],
])(
  'shows the replacement for %s through registered CLI arguments',
  async (flag, value, replacement) => {
    const messages: string[] = []
    vi.spyOn(process.stderr, 'write').mockImplementation(chunk => {
      messages.push(String(chunk))
      return true
    })
    const fs = new InMemoryFileSystemService({}, '/project', '/project')
    try {
      await runCli(
        ['node', 'pair-cli', 'run', 'delivery', '--card', '42', flag, ...(value ? [value] : [])],
        {
          fs,
          httpClient: { get: vi.fn(), request: vi.fn() } as never,
        },
      )
    } catch (error) {
      messages.push(String(error))
    }
    const output = messages.join('\n')
    expect(output).toContain(`${flag} was removed.`)
    expect(output).toContain(replacement)
  },
)
