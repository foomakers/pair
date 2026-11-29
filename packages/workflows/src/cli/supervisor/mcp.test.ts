import { describe, expect, it, vi } from 'vitest'

// #737 AC-3 and ADR-038: the host owns effects, validation and durable acknowledgement.
// This interface is the host-side boundary used by the MCP tools.
async function intervention(kind = 'generic', budget = 2) {
  const modulePath = './mcp'
  const { createDirectiveHandler } = await import(modulePath)
  const applied: unknown[] = []
  const history: unknown[] = []
  const handle = createDirectiveHandler({
    stepKind: kind,
    budget,
    apply: async (directive: unknown) => {
      applied.push(directive)
    },
    append: async (entry: unknown) => {
      history.push(entry)
    },
  })
  return { handle, applied, history }
}

describe('#737 AC-3 supervisor directive tools', () => {
  it.each([
    ['retry', { prompt: 'try again', note: 'fixed' }],
    ['continue', { note: 'safe' }],
    ['wait', { for: '1m', note: 'settling' }],
    ['kill', { note: 'stop' }],
    ['park', { note: 'later' }],
    ['ask-human', { question: 'Choose?', options: ['A', 'B'], recommend: 'A', note: 'decision' }],
  ])('applies %s and records it before acknowledging', async (name, input) => {
    const { handle, applied, history } = await intervention()
    expect(await handle(name, input)).toBe('applied')
    expect(applied).toEqual([{ do: name, ...input }])
    expect(history).toHaveLength(1)
  })

  it.each(['review', 'gate', 'approval'])('refuses to skip %s', async kind => {
    const { handle, applied, history } = await intervention(kind)
    expect(await handle('continue', { note: 'skip' })).toMatch(/^refused: .+/)
    expect(applied).toEqual([])
    expect(history).toHaveLength(1)
  })

  it('allows a corrected request after a refusal, but only one application', async () => {
    const { handle, applied, history } = await intervention('review')
    expect(await handle('continue', { note: 'skip' })).toMatch(/^refused: .+/)
    expect(await handle('retry', { note: 'fixed' })).toBe('applied')
    expect(await handle('retry', { note: 'again' })).toMatch(/^refused: .+/)
    expect(applied).toHaveLength(1)
    expect(history).toHaveLength(3)
  })

  it('refuses requests when the intervention budget is exhausted', async () => {
    const { handle, applied, history } = await intervention('generic', 0)
    expect(await handle('retry', { note: 'retry' })).toMatch(/^refused: .+/)
    expect(applied).toEqual([])
    expect(history).toHaveLength(1)
  })

  it.each([
    ['approve', { note: 'no' }],
    ['merge', { note: 'no' }],
    ['retry', { note: 'no', status: 'ok' }],
    ['ask-human', { note: 'missing question' }],
  ])('refuses malformed or forbidden %s calls', async (name, input) => {
    const { handle, applied, history } = await intervention()
    expect(await handle(name, input)).toMatch(/^refused: .+/)
    expect(applied).toEqual([])
    expect(history).toHaveLength(1)
  })

  it('does not acknowledge a directive when durable recording fails', async () => {
    const modulePath = './mcp'
    const { createDirectiveHandler } = await import(modulePath)
    const append = vi.fn().mockRejectedValue(new Error('disk failure'))
    const handle = createDirectiveHandler({
      stepKind: 'generic',
      budget: 1,
      apply: vi.fn(),
      append,
    })
    await expect(handle('retry', { note: 'retry' })).rejects.toThrow('disk failure')
  })
})
