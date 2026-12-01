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

describe('#740 T-2: watch tools next-event and note (AC-2, AC-6)', () => {
  async function watching() {
    const { createWatchHandler } = await import('./mcp')
    const { createEventQueue } = await import('../../engine/watch')
    const queue = createEventQueue()
    const notes: string[] = []
    const forwarded: unknown[] = []
    const handle = createWatchHandler({
      queue,
      note: async text => {
        notes.push(text)
      },
      directives: async (name, input) => {
        forwarded.push([name, input])
        return 'applied'
      },
    })
    return { handle, queue, notes, forwarded }
  }

  it('answers next-event at the next event, as JSON', async () => {
    const { handle, queue } = await watching()
    const pending = handle('next-event', {})
    queue.push({ event: 'step-start', step: 'build' })
    expect(JSON.parse(await pending)).toEqual({ event: 'step-start', step: 'build' })
  })

  it('tells the supervisor the run has ended once the queue is closed and drained', async () => {
    const { handle, queue } = await watching()
    queue.close()
    expect(await handle('next-event', {})).toBe('run-ended')
  })

  it('appends a note and acknowledges it', async () => {
    const { handle, notes } = await watching()
    expect(await handle('note', { text: 'build looks slow' })).toBe('noted')
    expect(notes).toEqual(['build looks slow'])
  })

  it.each([{}, { text: '  ' }, { text: 1 }, { text: 'x', extra: 1 }])(
    'refuses an invalid note %j',
    async input => {
      const { handle, notes } = await watching()
      expect(await handle('note', input)).toBe('refused: invalid fields')
      expect(notes).toEqual([])
    },
  )

  it('forwards every other tool to the directive handler', async () => {
    const { handle, forwarded } = await watching()
    expect(await handle('kill', { note: 'stuck' })).toBe('applied')
    expect(forwarded).toEqual([['kill', { note: 'stuck' }]])
  })
})

describe('#740 F-3: watch tool list', () => {
  it('does not advertise ask-human to a watching supervisor', async () => {
    const { listTools } = await import('./mcp')
    expect(listTools(true).map(tool => tool.name)).toEqual([
      'next-event',
      'note',
      'retry',
      'continue',
      'wait',
      'kill',
      'park',
    ])
  })
})
