import { afterEach, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileSystemService as disk, InMemoryFileSystemService } from '@pair/content-ops'
import type { Config } from '#registry'
import { createSkillProbe } from './skill-probe'

// Real boundary: the probe talks JSON lines over stdio to a Codex binary found on PATH.
afterEach(() => vi.unstubAllEnvs())

it('reads the enabled skills a Codex app-server reports over stdio', () => {
  const root = disk.realpathSync(disk.mkdtempSync(join(tmpdir(), 'pair-skill-probe-')))
  try {
    vi.stubEnv('PATH', root)
    vi.stubEnv('HOME', join(root, 'home'))
    const executable = join(root, 'codex')
    disk.writeFileSync(
      executable,
      `#!${process.execPath}
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  const skills = [{ name: 'control', enabled: true }, { name: 'off', enabled: false }];
  console.log(JSON.stringify({ id, result: method === 'skills/list' ? { data: [{ skills }] } : {} }));
});`,
    )
    disk.chmodSync(executable, 0o755)
    const exists = createSkillProbe(
      new InMemoryFileSystemService(
        {
          [`${root}/.agents/skills/control/SKILL.md`]: '',
          [`${root}/.agents/skills/off/SKILL.md`]: '',
        },
        root,
        root,
      ),
      { asset_registries: {} } as unknown as Config,
      root,
      true,
      'codex',
    )
    expect([exists('control'), exists('off')]).toEqual([true, false])
  } finally {
    disk.rmSync(root, { recursive: true, force: true })
  }
})
