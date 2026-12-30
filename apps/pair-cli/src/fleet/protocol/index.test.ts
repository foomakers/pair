import { describe, expect, it } from 'vitest'
import { FLEET_EVENT_SCHEMAS, FLEET_EVENT_TYPES, FLEET_EXAMPLES } from './index'

const eventNames = [
  'runner.hello',
  'runner.heartbeat',
  'runner.bye',
  'run.snapshot',
  'run.started',
  'run.ended',
  'step.started',
  'step.ended',
  'step.parked',
  'step.fault',
  'telemetry.row',
  'log.chunk',
] as const

describe('Fleet v1 contract (#878 AC5)', () => {
  it('publishes the twelve read-only event types', () => {
    expect(FLEET_EVENT_TYPES.filter(type => type.startsWith('pair.fleet.v1.'))).toEqual(
      eventNames.map(name => `pair.fleet.v1.${name}`),
    )
  })

  it.each(eventNames)('publishes a standalone schema and example for %s', name => {
    const type = `pair.fleet.v1.${name}` as const
    expect(FLEET_EVENT_SCHEMAS[type]).toMatchObject({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      additionalProperties: false,
      properties: { type: { const: type } },
    })
    expect(FLEET_EXAMPLES[type].type).toBe(type)
  })
})
