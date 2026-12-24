import { posix, win32 } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadProjectPatterns } from './project-patterns'
import { redact } from './redact'

const root = '/work/project'
const configPath = '/work/project/.pair/fleet/redaction.json'
const rule = { name: 'project-id', regex: 'demo-\\d+' }

describe('loadProjectPatterns (#879 AC3 and AC4)', () => {
  it.each([
    { platform: 'linux', repoRoot: root, file: configPath, path: posix },
    {
      platform: 'win32',
      repoRoot: 'C:\\work\\project',
      file: 'C:\\work\\project\\.pair\\fleet\\redaction.json',
      path: win32,
    },
  ])('loads repo-local patterns on $platform', ({ repoRoot, file, path }) => {
    const fs = {
      readFileSync: (requested: string) => {
        if (requested === file) return JSON.stringify({ patterns: [rule] })
        throw Object.assign(new Error('Missing configuration'), { code: 'ENOENT' })
      },
    }
    const patterns = loadProjectPatterns(repoRoot, fs, path)
    expect(redact('demo-1 demo-2', patterns)).toBe('[REDACTED:project-id] [REDACTED:project-id]')
  })

  it('keeps built-ins active if the config file is absent', () => {
    const fs = {
      readFileSync: () => {
        throw Object.assign(new Error('Missing configuration'), { code: 'ENOENT' })
      },
    }
    const patterns = loadProjectPatterns(root, fs, posix)
    expect(patterns).toEqual([])
    expect(redact('ghp_Example123', patterns)).toBe('[REDACTED:github-token]')
  })

  it.each([
    { kind: 'malformed JSON', source: '{"patterns": [', context: [] },
    { kind: 'non-array patterns', source: '{"patterns":null}', context: [] },
    {
      kind: 'disabled built-in',
      source: JSON.stringify({ patterns: [], disable: ['github-token'] }),
      context: ['github-token'],
    },
    {
      kind: 'redefined built-in',
      source: JSON.stringify({ patterns: [{ ...rule, name: 'github-token' }] }),
      context: ['github-token'],
    },
    {
      kind: 'invalid regex',
      source: JSON.stringify({ patterns: [{ ...rule, regex: '[' }] }),
      context: ['project-id'],
    },
    {
      kind: 'invalid name',
      source: JSON.stringify({ patterns: [{ ...rule, name: 'Project_ID' }] }),
      context: ['Project_ID'],
    },
    {
      kind: 'duplicate name',
      source: JSON.stringify({ patterns: [rule, { ...rule, regex: 'other-\\d+' }] }),
      context: ['project-id'],
    },
  ])('rejects $kind and identifies the config', ({ source, context }) => {
    const load = () => loadProjectPatterns(root, { readFileSync: () => source }, posix)
    for (const fragment of [configPath, ...context]) expect(load).toThrow(fragment)
  })

  it('rejects a config read denied by the filesystem and identifies the config', () => {
    const fs = {
      readFileSync: () => {
        throw Object.assign(new Error('Permission denied'), { code: 'EACCES' })
      },
    }
    expect(() => loadProjectPatterns(root, fs, posix)).toThrow(configPath)
  })
})
