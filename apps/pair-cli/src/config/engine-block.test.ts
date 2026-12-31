import { describe, it, expect } from 'vitest'
import { readEngineDeclaration, readRunDeclaration } from './engine-block'

const KNOWN = ['pi', 'opencode', 'claude'] as const

describe('readEngineDeclaration', () => {
  it('reports nothing when the block is absent (delta-only, never a warning)', () => {
    expect(readEngineDeclaration({ asset_registries: {} }, KNOWN)).toEqual({ errors: [] })
  })

  it('reports nothing for a config that is not even an object', () => {
    expect(readEngineDeclaration(undefined, KNOWN)).toEqual({ errors: [] })
    expect(readEngineDeclaration('nope', KNOWN)).toEqual({ errors: [] })
  })

  it('reads a valid declaration', () => {
    expect(readEngineDeclaration({ engine: { id: 'pi' } }, KNOWN)).toEqual({
      engine: 'pi',
      // `bin` and `model` are always present and empty when undeclared: an absent map and an empty
      // one mean the same thing to the resolver, and one shape is easier to consume than two.
      bin: {},
      model: {},
      errors: [],
    })
  })

  it('rejects a non-object block', () => {
    expect(readEngineDeclaration({ engine: 'pi' }, KNOWN).errors).toEqual([
      'engine: must be an object, e.g. {"engine": {"id": "pi"}}',
    ])
    expect(readEngineDeclaration({ engine: ['pi'] }, KNOWN).errors).toHaveLength(1)
  })

  it('rejects an unknown engine id rather than dropping to the default', () => {
    const outcome = readEngineDeclaration({ engine: { id: 'opencde' } }, KNOWN)

    expect(outcome.engine).toBeUndefined()
    expect(outcome.errors).toEqual([
      "engine.id: unknown engine 'opencde' (supported: pi, opencode, claude)",
    ])
  })

  it('rejects a missing or empty id', () => {
    expect(readEngineDeclaration({ engine: {} }, KNOWN).errors).toEqual([
      'engine.id: must be a non-empty string',
    ])
    expect(readEngineDeclaration({ engine: { id: '  ' } }, KNOWN).errors).toHaveLength(1)
  })

  it('rejects unknown fields — nothing unrecognised reaches a spawn', () => {
    const outcome = readEngineDeclaration(
      { engine: { id: 'pi', args: ['--dangerously-skip-permissions'] } },
      KNOWN,
    )

    expect(outcome.engine).toBeUndefined()
    expect(outcome.errors).toEqual(['engine: unknown field(s) args'])
  })

  it('reads `engine.bin`, the per-machine executable paths the resolver consults first', () => {
    expect(readEngineDeclaration({ engine: { id: 'pi', bin: { pi: '/opt/pi' } } }, KNOWN)).toEqual({
      engine: 'pi',
      bin: { pi: '/opt/pi' },
      model: {},
      errors: [],
    })
  })

  it('refuses a bin map that names an engine nobody supports, or a blank path', () => {
    // Both would otherwise be silently ignored, and the operator would keep seeing "not installed"
    // for a binary they believe they declared.
    expect(
      readEngineDeclaration({ engine: { id: 'pi', bin: { nope: '/opt/x' } } }, KNOWN).errors,
    ).toEqual([`engine.bin: unknown engine 'nope' (supported: ${KNOWN.join(', ')})`])
    expect(
      readEngineDeclaration({ engine: { id: 'pi', bin: { pi: '  ' } } }, KNOWN).errors,
    ).toEqual(['engine.bin.pi: must be a non-empty path'])
    expect(readEngineDeclaration({ engine: { id: 'pi', bin: 'nope' } }, KNOWN).errors).toHaveLength(
      1,
    )
  })

  it("reads `engine.model`, the run-wide model pin (per-stage selection stays #488's)", () => {
    expect(
      readEngineDeclaration({ engine: { id: 'pi', model: { pi: 'openai-codex/gpt-5.5' } } }, KNOWN),
    ).toEqual({
      engine: 'pi',
      bin: {},
      model: { pi: 'openai-codex/gpt-5.5' },
      errors: [],
    })
    expect(
      readEngineDeclaration({ engine: { id: 'pi', model: { pi: '' } } }, KNOWN).errors,
    ).toEqual(['engine.model.pi: must be a non-empty path'])
  })
})

describe('US-573 AC5: engine.idleTimeout', () => {
  it('reads a positive integer of seconds', () => {
    expect(
      readEngineDeclaration({ engine: { id: 'pi', idleTimeout: 900 } }, KNOWN).idleTimeout,
    ).toBe(900)
  })

  it('rejects anything but a positive integer', () => {
    for (const bad of [0, -1, 1.5, '900'])
      expect(
        readEngineDeclaration({ engine: { id: 'pi', idleTimeout: bad } }, KNOWN).errors,
      ).toEqual(['engine.idleTimeout: must be a positive integer of seconds'])
  })
})

it.each([1.5, '10', null])(
  '#922 AC5 rejects a non-integer wait cap (%j)',
  rateLimitWaitCapMinutes => {
    const engine = { id: 'pi', rateLimitWaitCapMinutes }
    expect(readEngineDeclaration({ engine }, KNOWN).errors).toEqual([
      expect.stringContaining('engine.rateLimitWaitCapMinutes'),
    ])
  },
)

describe('#617 AC-2/5: run defaults and per-agent declarations', () => {
  it('reads sparse defaults and agent settings without selecting an engine from an agent', () => {
    expect(
      readRunDeclaration(
        {
          run: {
            defaults: { engine: 'pi', model: 'base', idleTimeout: 30 },
            agents: {
              pi: { command: '/opt/pi', args: ['--literal', '$(touch x)'], model: 'agent' },
            },
          },
        },
        KNOWN,
      ),
    ).toEqual({
      defaults: { engine: 'pi', model: 'base', idleTimeout: 30 },
      agents: { pi: { command: '/opt/pi', args: ['--literal', '$(touch x)'], model: 'agent' } },
      errors: [],
    })
  })

  it.each([
    [{ agents: { wrong: { model: 'x' } } }, /run\.agents\.wrong.*unknown engine/],
    [{ agents: { pi: { effort: 'high' } } }, /run\.agents\.pi\.effort.*unknown field/],
    [{ agents: { pi: { engine: 'claude' } } }, /run\.agents\.pi\.engine.*unknown field/],
    [{ agents: { pi: { args: 'bad' } } }, /run\.agents\.pi\.args.*array/],
    [{ defaults: { engine: 'wrong' } }, /run\.defaults\.engine.*unknown engine/],
    [{ defaults: { effort: 'low' } }, /run\.defaults\.effort.*unknown field/],
  ])('rejects malformed unused entries before dispatch', (run, message) => {
    expect(readRunDeclaration({ run }, KNOWN).errors.join('; ')).toMatch(message)
  })
})

describe('#918 engine.backoff', () => {
  const read = (backoff: unknown) => readEngineDeclaration({ engine: { id: 'pi', backoff } }, KNOWN)

  it('reads the project values', () => {
    const backoff = { base: 0, factor: 3, cap: 60, jitter: 0 }
    expect(read(backoff)).toMatchObject({ backoff, errors: [] })
  })

  it.each([
    [{ base: -1 }, 'engine.backoff.base: must be seconds, 0 or more'],
    [{ factor: 0.5 }, 'engine.backoff.factor: must be a number, 1 or more'],
    [{ cap: '5m' }, 'engine.backoff.cap: must be seconds, 0 or more'],
    [{ jitter: 2 }, 'engine.backoff.jitter: must be a number between 0 and 1'],
    [{ max: 1 }, 'engine.backoff.max: unknown field'],
    [5, 'engine.backoff: must be an object'],
  ])('rejects %j', (backoff, error) => expect(read(backoff).errors).toEqual([error]))
})
