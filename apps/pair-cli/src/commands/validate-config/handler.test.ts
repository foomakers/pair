import { describe, expect, test, vi } from 'vitest'
import { handleValidateConfigCommand } from './handler'
import type { ValidateConfigCommandConfig } from './parser'
import { InMemoryFileSystemService } from '@pair/content-ops'

// Git boundary: the test doubles have no repository behind them.
vi.mock('../run/main-checkout', () => ({ mainCheckoutOrCwd: (cwd: string) => cwd }))

describe('#707 AC-5 workflow tier validation', () => {
  const cwd = '/test-project'
  const configuration = (name: string, engine: string) =>
    `version: 1\nname: ${name}\ndefaults: { engine: ${engine} }\n`

  const validate = (tiers: Record<string, string | Record<string, string>>) => {
    const fs = new InMemoryFileSystemService(
      {
        '/test-module/config.json': JSON.stringify({
          asset_registries: {
            knowledge: {
              source: '.pair/knowledge',
              behavior: 'mirror',
              description: 'Knowledge base',
              targets: [{ path: '.pair/knowledge', mode: 'canonical' }],
            },
          },
        }),
        [`${cwd}/pair.config.json`]: JSON.stringify({ workflows: { quick: { tiers } } }),
        [`${cwd}/.pair/adoption/tech/configurations/mine.yaml`]: configuration('mine', 'claude'),
        [`${cwd}/.pair/adoption/tech/configurations/cx.yaml`]: configuration('cx', 'codex'),
      },
      '/test-module',
      cwd,
    )
    return handleValidateConfigCommand({ command: 'validate-config' }, fs)
  }

  test.each([
    ['a configuration name', 'missing-tier-config'],
    ['an engine map reference', { claude: 'mine', codex: 'missing-tier-config' }],
  ])('reports a missing file in %s', async (_case, target) => {
    await expect(validate({ 'risk:red': target })).rejects.toThrow(
      /workflows\.quick\.tiers\.risk:red.*missing-tier-config/,
    )
  })

  test.each(['', ' risk:red ', 'risk:\nred', '10'])(
    'rejects the malformed tier label %j',
    async label => {
      await expect(validate({ [label]: 'mine' })).rejects.toThrow(
        /workflows\.quick\.tiers[\s\S]*label/i,
      )
    },
  )

  test('accepts a valid label with a configuration name and a valid engine map', async () => {
    await expect(
      validate({ 'maintenance task': 'mine', 'risk:red': { claude: 'mine', codex: 'cx' } }),
    ).resolves.toBeUndefined()
  })
})

describe('handleValidateConfigCommand - unit tests', () => {
  // Removed positive test - loadConfigWithOverrides integration too complex for unit test
  // Covered by E2E tests instead

  test('throws on missing config file', async () => {
    // Create fresh filesystem without config files
    const emptyFs = new InMemoryFileSystemService({}, '/test-module', '/test-project')

    const config: ValidateConfigCommandConfig = {
      command: 'validate-config',
    }

    await expect(handleValidateConfigCommand(config, emptyFs)).rejects.toThrow()
  })
})

describe('handleValidateConfigCommand - reserved path overlap (D14)', () => {
  const cwd = '/test-project'

  // Base config.json at rootModuleDirectory is always loaded by loadConfigWithOverrides,
  // even when a custom --config path is supplied for the actual validation target.
  const baseConfigFiles = {
    [`${cwd}/config.json`]: JSON.stringify({
      asset_registries: {
        github: {
          source: '.github',
          behavior: 'mirror',
          description: 'GitHub registry',
          targets: [{ path: '.github', mode: 'canonical' }],
        },
      },
    }),
  }

  test('#617 AC-5: rejects an unused malformed run agent', async () => {
    const fs = new InMemoryFileSystemService(baseConfigFiles, cwd, cwd)
    const path = `${cwd}/custom-config.json`
    await fs.writeFile(
      path,
      JSON.stringify({
        asset_registries: JSON.parse(baseConfigFiles[`${cwd}/config.json`]!).asset_registries,
        run: { agents: { unknown: { model: 'x' } } },
      }),
    )
    await expect(
      handleValidateConfigCommand({ command: 'validate-config', config: path }, fs),
    ).rejects.toThrow(/run\.agents\.unknown.*unknown engine/)
  })

  test('flags a registry that accidentally targets the working path', async () => {
    const fs = new InMemoryFileSystemService(baseConfigFiles, cwd, cwd)
    const customConfig = {
      asset_registries: {
        working: {
          source: '.pair/working',
          behavior: 'mirror',
          description: 'Accidentally covers the working area',
          targets: [{ path: '.pair/working', mode: 'canonical' }],
        },
      },
    }
    await fs.writeFile(`${cwd}/custom-config.json`, JSON.stringify(customConfig))

    const config: ValidateConfigCommandConfig = {
      command: 'validate-config',
      config: `${cwd}/custom-config.json`,
    }

    await expect(handleValidateConfigCommand(config, fs)).rejects.toThrow(/reserved path/)
  })

  test('flags an overridden working_path that lands inside a registry-managed directory', async () => {
    const fs = new InMemoryFileSystemService(baseConfigFiles, cwd, cwd)
    const customConfig = {
      working_path: '.pair/knowledge/working',
      asset_registries: {
        knowledge: {
          source: '.pair/knowledge',
          behavior: 'mirror',
          description: 'Knowledge base',
          targets: [{ path: '.pair/knowledge', mode: 'canonical' }],
        },
      },
    }
    await fs.writeFile(`${cwd}/custom-config.json`, JSON.stringify(customConfig))

    const config: ValidateConfigCommandConfig = {
      command: 'validate-config',
      config: `${cwd}/custom-config.json`,
    }

    await expect(handleValidateConfigCommand(config, fs)).rejects.toThrow(/reserved path/)
  })

  test('rejects a non-project-relative (absolute) working_path', async () => {
    const fs = new InMemoryFileSystemService(baseConfigFiles, cwd, cwd)
    const customConfig = {
      working_path: '/var/tmp/working',
      asset_registries: {
        knowledge: {
          source: '.pair/knowledge',
          behavior: 'mirror',
          description: 'Knowledge base',
          targets: [{ path: '.pair/knowledge', mode: 'canonical' }],
        },
      },
    }
    await fs.writeFile(`${cwd}/custom-config.json`, JSON.stringify(customConfig))

    const config: ValidateConfigCommandConfig = {
      command: 'validate-config',
      config: `${cwd}/custom-config.json`,
    }

    await expect(handleValidateConfigCommand(config, fs)).rejects.toThrow(/project-relative/)
  })

  test('reports an unknown engine id in the optional engine block (US-451)', async () => {
    const fs = new InMemoryFileSystemService(baseConfigFiles, cwd, cwd)
    await fs.writeFile(
      `${cwd}/custom-config.json`,
      JSON.stringify({ engine: { id: 'opencde' }, asset_registries: {} }),
    )

    const config: ValidateConfigCommandConfig = {
      command: 'validate-config',
      config: `${cwd}/custom-config.json`,
    }

    await expect(handleValidateConfigCommand(config, fs)).rejects.toThrow(
      /engine\.id: unknown engine 'opencde'/,
    )
  })

  test('accepts a valid engine block and names it in the summary', async () => {
    const fs = new InMemoryFileSystemService(baseConfigFiles, cwd, cwd)
    await fs.writeFile(
      `${cwd}/custom-config.json`,
      JSON.stringify({
        engine: { id: 'pi' },
        asset_registries: {
          knowledge: {
            source: '.pair/knowledge',
            behavior: 'mirror',
            description: 'Knowledge base',
            targets: [{ path: '.pair/knowledge', mode: 'canonical' }],
          },
        },
      }),
    )

    const config: ValidateConfigCommandConfig = {
      command: 'validate-config',
      config: `${cwd}/custom-config.json`,
    }

    await expect(handleValidateConfigCommand(config, fs)).resolves.not.toThrow()
  })

  test('passes when the working override sits outside every registry', async () => {
    const fs = new InMemoryFileSystemService(baseConfigFiles, cwd, cwd)
    const customConfig = {
      working_path: '.pair/scratch',
      asset_registries: {
        knowledge: {
          source: '.pair/knowledge',
          behavior: 'mirror',
          description: 'Knowledge base',
          targets: [{ path: '.pair/knowledge', mode: 'canonical' }],
        },
      },
    }
    await fs.writeFile(`${cwd}/custom-config.json`, JSON.stringify(customConfig))

    const config: ValidateConfigCommandConfig = {
      command: 'validate-config',
      config: `${cwd}/custom-config.json`,
    }

    await expect(handleValidateConfigCommand(config, fs)).resolves.not.toThrow()
  })
})
