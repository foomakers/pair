import { describe, expect, it } from 'vitest'
import { FLEET_EXAMPLES, negotiate } from './index'

describe('negotiate (#878 T-3, AC3)', () => {
  it('chooses protocol 1 when hello offers 1 and 2 to a v1 hub', () => {
    const hello = FLEET_EXAMPLES['pair.fleet.v1.runner.hello']
    expect(negotiate(hello.data.protocol, [1])).toEqual({ protocol: 1 })
  })

  it('chooses the highest common protocol regardless of the order offered or supported', () => {
    expect(negotiate([1, 4, 3, 2], [2, 5, 3, 1])).toEqual({ protocol: 3 })
  })

  it('reports the supported versions when no offered protocol is common', () => {
    expect(negotiate([1, 2], [3, 4])).toEqual({
      error: 'unsupported-protocol',
      supported: [3, 4],
    })
  })
})
