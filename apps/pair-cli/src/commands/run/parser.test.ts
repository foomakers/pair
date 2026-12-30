import { describe, it, expect } from 'vitest'
import { parseRunCommand } from './parser'
import { readEngineDeclaration } from '../../config/engine-block'
import { declaredRunIdleTimeout } from './run-context'

describe('parseRunCommand', () => {
  it.each([
    [{ stopAt: 'tomorrow' }, '--stop-at'],
    [{ stopAt: '2027-02-30T06:00:00Z' }, '--stop-at'],
    [{ maxDuration: '0s' }, '--max-duration'],
    [{ maxDuration: '5days' }, '--max-duration'],
    [{ tokenBudget: '1.5' }, '--token-budget'],
    [{ tokenBudget: '0' }, '--token-budget'],
    [{ tokenBudget: '9007199254740992' }, '--token-budget'],
    [{ stopGrace: '-1s', maxDuration: '1h' }, '--stop-grace'],
  ] as const)('#921 AC1 refuses invalid run limits %j before launch', (options, flag) => {
    expect(() => parseRunCommand({ card: '921', ...options }, ['quick'])).toThrow(flag)
  })

  it('#921 AC7 a token budget forces usage collection even with --no-telemetry', () => {
    const batch = parseRunCommand({ root: '921', tokenBudget: '50', telemetry: false }, ['quick'])
    expect(batch.telemetry).toBe(true)
  })

  it('#948 inventory is a separate read-only run action and cannot launch a workflow', () => {
    expect(parseRunCommand({ worktreeInventory: true, json: true }).worktreeInventory).toBe(true)
    expect(() => parseRunCommand({ worktreeInventory: true, card: '948' })).toThrow(/inventory/)
    expect(() => parseRunCommand({ worktreeInventory: true }, ['delivery'])).toThrow(/inventory/)
  })

  it('AC-24: carries an explicit telemetry flag and leaves absence to adoption', () => {
    expect(parseRunCommand({ card: '645' }).telemetry).toBeUndefined()
    expect(parseRunCommand({ card: '645', telemetry: true }).telemetry).toBe(true)
    expect(parseRunCommand({ card: '645', telemetry: false }).telemetry).toBe(false)
  })

  it('US-573 AC5: --iteration-timeout is an opt-in total cap (no default); --idle-timeout is carried when passed', () => {
    expect(parseRunCommand({}).iterationTimeoutSeconds).toBeUndefined()
    expect(parseRunCommand({}).idleTimeoutSeconds).toBeUndefined()
    expect(parseRunCommand({ idleTimeout: '600' }).idleTimeoutSeconds).toBe(600)
    expect(() => parseRunCommand({ idleTimeout: '0' })).toThrow(/--idle-timeout/)
  })

  it('US-573 AC3: --quiet, --json and --no-color pick the output mode; quiet and json are exclusive', () => {
    expect(parseRunCommand({}).output).toBeUndefined()
    expect(parseRunCommand({ quiet: true }).output).toBe('quiet')
    expect(parseRunCommand({ json: true }).output).toBe('json')
    expect(parseRunCommand({ color: false }).noColor).toBe(true)
    expect(() => parseRunCommand({ quiet: true, json: true })).toThrow(/--quiet.*--json/)
  })

  it('carries every flag into the typed config', () => {
    const config = parseRunCommand({
      engine: 'pi',
      skill: 'pair-next',
      root: '212',
      filter: 'risk:green',
      cwd: '/tmp/project',
      autonomous: true,
      approveProjectTrust: true,
      iterationTimeout: '90',
      dryRun: true,
    })

    expect(config).toEqual({
      command: 'run',
      engine: 'pi',
      invocation: { kind: 'skill', name: 'pair-next' },
      scope: { root: '212', filter: 'risk:green' },
      cwd: '/tmp/project',
      autonomous: true,
      approveProjectTrust: true,
      approveIneligible: false,
      iterationTimeoutSeconds: 90,
      dryRun: true,
    })
  })

  it('rejects --skill together with --prompt', () => {
    expect(() => parseRunCommand({ skill: 'pair-loop', prompt: 'do the thing' })).toThrow(
      '--skill and --prompt are mutually exclusive',
    )
  })

  it('rejects an unknown engine, naming the supported ones', () => {
    expect(() => parseRunCommand({ engine: 'cursor' })).toThrow(
      "Unknown engine 'cursor'. Supported engines: pi, opencode, claude",
    )
  })

  it.each([
    ['skill', '--skill'],
    ['cwd', '--cwd'],
  ])('rejects an empty %s value', (key, flag) => {
    expect(() => parseRunCommand({ [key]: '   ' })).toThrow(
      `${flag} was passed with an empty value`,
    )
  })

  it('rejects an empty --prompt', () => {
    expect(() => parseRunCommand({ prompt: '  ' })).toThrow(
      '--prompt was passed with an empty value',
    )
  })

  /**
   * Round 6, Major: `--root` and `--filter` reach `buildPromptText` exactly as the policy-read
   * values do, and were the only two of the five that carried NO content check — `optionalText` did
   * a trim and a non-empty check. The intended caller for these flags is CI/cron, where the value
   * is routinely interpolated from somewhere else.
   */
  describe('CLI values that reach an agent prompt are content-checked', () => {
    it('bounds --root length, so a 50k id cannot be re-rendered every iteration (round 7, m2)', () => {
      expect(() => parseRunCommand({ root: 'a'.repeat(50_000) })).toThrow(/--root/)
    })

    it.each([['an unbounded payload', 'a'.repeat(4000)]])(
      'rejects --filter carrying %s',
      (_case, value) => {
        expect(() => parseRunCommand({ filter: value })).toThrow(/--filter/)
      },
    )
  })

  it('rejects more than one positional argument', () => {
    expect(() => parseRunCommand({ card: '627' }, ['quick', 'stray'])).toThrow(
      "Command 'run' accepts one positional argument, the workflow name: quick, stray",
    )
  })
})

describe('parseRunCommand: a workflow name (US-652)', () => {
  it('accepts --more-rounds only with a workflow and a positive integer (#670 AC-5)', () => {
    expect(parseRunCommand({ card: '627', moreRounds: '3' }, ['quick']).workflow).toMatchObject({
      moreRounds: 3,
    })
    expect(() => parseRunCommand({ card: '627', moreRounds: '0' }, ['quick'])).toThrow(
      /positive integer/,
    )
    expect(() => parseRunCommand({ card: '627', moreRounds: '1' })).toThrow(/needs a workflow/)
  })
  it('carries the workflow, its card and the flags of the run', () => {
    expect(parseRunCommand({ card: '627' }, ['quick']).workflow).toEqual({
      name: 'quick',
      card: '627',
      restart: false,
    })
    expect(
      parseRunCommand({ card: '627', runId: 'mine', restart: true }, ['flows/quick.yaml']).workflow,
    ).toEqual({ name: 'flows/quick.yaml', card: '627', runId: 'mine', restart: true })
  })

  it('#672: carries --config, --config-override and --reconfigure; refuses them without a workflow, and --reconfigure alone', () => {
    expect(
      parseRunCommand(
        { card: '627', config: 'mine', configOverride: '{"a":1}', reconfigure: true },
        ['quick'],
      ).workflow,
    ).toEqual({
      name: 'quick',
      card: '627',
      restart: false,
      config: 'mine',
      configOverride: '{"a":1}',
      reconfigure: true,
    })
    expect(() => parseRunCommand({ card: '627', config: 'mine' })).toThrow(/need a workflow name/)
    expect(() => parseRunCommand({ card: '627', reconfigure: true }, ['quick'])).toThrow(
      /--reconfigure needs --config/,
    )
  })

  it('#840: carries --param and --params-file; refuses them without a workflow', () => {
    expect(
      parseRunCommand({ card: '627', param: ['a=1', 'b=x=y'], paramsFile: 'p.yaml' }, ['quick'])
        .workflow,
    ).toEqual({
      name: 'quick',
      card: '627',
      restart: false,
      params: { a: '1', b: 'x=y' },
      paramsFile: 'p.yaml',
    })
    expect(() => parseRunCommand({ card: '627', param: ['a=1'] })).toThrow(/need a workflow name/)
    expect(() => parseRunCommand({ card: '627', param: ['a'] }, ['quick'])).toThrow(/name=value/)
  })

  it('AC-7: leaves `--card` alone on the delivery cycle, with no workflow', () => {
    const config = parseRunCommand({ card: '627' })
    expect(config.workflow).toBeUndefined()
    expect(config.dispatch).toEqual({ card: '627', tags: [] })
    expect(config.dispatch?.runId).toBe('story-627')
  })

  it('accepts an unscoped workflow for preview and confirmation', () => {
    expect(parseRunCommand({}, ['quick']).workflowBatch).toMatchObject({ name: 'quick' })
  })

  it('refuses --restart without a workflow name', () => {
    expect(() => parseRunCommand({ card: '627', restart: true })).toThrow(
      '--restart was passed without a workflow name',
    )
  })

  it.each([
    ['a workflow name', { card: '627' }, 'a`b', /the workflow name/],
    ['a card id', { card: '62 7' }, 'quick', /--card/],
    ['a run id', { card: '627', runId: '../x' }, 'quick', /--run-id/],
  ])('refuses %s that is not safe', (_name, options, workflow, message) => {
    expect(() => parseRunCommand(options, [workflow])).toThrow(message)
  })
})

describe('implicit workflow selection', () => {
  it('carries the card for default workflow routing', () => {
    expect(parseRunCommand({ card: '217' }).dispatch?.card).toBe('217')
  })

  it('rejects an invalid card identifier', () => {
    expect(() => parseRunCommand({ card: '../other' })).toThrow(/--card/)
  })

  it('refuses to combine a card and a root in a named workflow', () => {
    expect(() => parseRunCommand({ card: '217', root: '641' }, ['delivery'])).toThrow(/--root/)
  })

  it("accepts --filter '*' as a scope", () => {
    expect(parseRunCommand({ parallel: '2', filter: '*' }).scope.filter).toBe('*')
  })
})

describe('timeout-bounds', () => {
  /** setTimeout's delay is a signed 32-bit ms count: 2147483 s is the largest whole-second bound. */
  const MAX_SECONDS = 2147483
  const OVER = String(MAX_SECONDS + 1)

  const engineBlock = (idleTimeout: number) =>
    readEngineDeclaration({ engine: { id: 'claude', idleTimeout } }, ['claude'])

  describe('r0-4: idle and total timeouts are bounded to what setTimeout can hold', () => {
    it('#617 AC-2: agent idle timeout precedes run default and legacy', () => {
      const config = {
        engine: { id: 'pi', idleTimeout: 10 },
        run: { defaults: { idleTimeout: 20 }, agents: { pi: { idleTimeout: 30 } } },
      }
      expect(declaredRunIdleTimeout(config as never, 'pi')).toBe(30)
      expect(
        declaredRunIdleTimeout(
          { ...config, run: { defaults: { idleTimeout: 20 } } } as never,
          'pi',
        ),
      ).toBe(20)
    })
    it('W-r0-4a: --idle-timeout above 2147483 s is refused', () => {
      expect(() => parseRunCommand({ idleTimeout: OVER })).toThrow(/--idle-timeout/)
    })

    it('W-r0-4b: --iteration-timeout above 2147483 s is refused', () => {
      expect(() => parseRunCommand({ iterationTimeout: OVER })).toThrow(/--iteration-timeout/)
    })

    it('W-r0-4d: pair.config.json engine.idleTimeout above 2147483 s is an error', () => {
      const outcome = engineBlock(MAX_SECONDS + 1)
      expect(outcome.idleTimeout).toBeUndefined()
      expect(outcome.errors.join('\n')).toMatch(/idleTimeout/)
    })

    it('C-r0-4a: exactly 2147483 s is accepted by every source', () => {
      expect(parseRunCommand({ idleTimeout: String(MAX_SECONDS) }).idleTimeoutSeconds).toBe(
        MAX_SECONDS,
      )
      expect(
        parseRunCommand({ iterationTimeout: String(MAX_SECONDS) }).iterationTimeoutSeconds,
      ).toBe(MAX_SECONDS)

      expect(engineBlock(MAX_SECONDS)).toMatchObject({ idleTimeout: MAX_SECONDS, errors: [] })
    })

    it('C-r0-4b: the bound is timeout-specific — shared integer flags still accept values above it', () => {
      const above = MAX_SECONDS + 1
      expect(
        parseRunCommand({ card: '487', moreRounds: OVER }, ['delivery']).workflow?.moreRounds,
      ).toBe(above)
    })
  })
})
