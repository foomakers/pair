import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { readIterationOutcome, toLines, finalTextOf } from './stream-reader'
import { ENGINES, type EngineId } from './engines'
import { runEventLine, type RunEvent } from './run-events'
import { relayLines } from './spawn'

/** Feeds a recorded stream through the reader the way a child process would: in chunks. */
async function readFixture(name: string, engine: EngineId, chunkSize = 64) {
  const content = readFileSync(join(__dirname, '__fixtures__', name), 'utf-8')
  const chunks = (async function* () {
    for (let index = 0; index < content.length; index += chunkSize) {
      yield content.slice(index, index + chunkSize)
    }
  })()
  return readIterationOutcome(toLines(chunks), ENGINES[engine])
}

describe('readIterationOutcome — per engine, from recorded streams', () => {
  it('reads a claude success from its result event', async () => {
    const result = await readFixture('claude-success.jsonl', 'claude')

    expect(result.outcome).toBe('success')
    expect(result.detail).toContain('success')
  })

  it('reads a claude failure from the same event, by subtype', async () => {
    const result = await readFixture('claude-failure.jsonl', 'claude')

    expect(result.outcome).toBe('failed')
  })

  it('reads an opencode success from a step_finish with reason stop', async () => {
    const result = await readFixture('opencode-success.jsonl', 'opencode')

    expect(result.outcome).toBe('success')
  })

  it('does not treat an intermediate tool-call step as terminal', async () => {
    // A stream whose first step_finish carries reason "tool-calls" must run on to the real one.
    const result = await readFixture('opencode-intermediate-steps.jsonl', 'opencode')

    expect(result.outcome).toBe('success')
  })

  it('reads a pi success from agent_settled', async () => {
    const result = await readFixture('pi-success.jsonl', 'pi')

    expect(result.outcome).toBe('success')
  })
})

describe('readIterationOutcome — claude stage with no parseable result (US-654)', () => {
  const streamWith = (result: unknown) =>
    (async function* () {
      yield JSON.stringify({ type: 'result', subtype: 'success', result }) + '\n'
    })()

  it('AC-1: prose + bare next → no final, detail ends with the last-message tail', async () => {
    const result = await readFixture('claude-prose-final.jsonl', 'claude')

    expect(result.final).toBeUndefined()
    expect(result.detail).toMatch(
      / — no parseable result in the last agent message: …Prepare ok\..*"round": 1 \}$/s,
    )
  })

  it.each([[''], [undefined], [42]])(
    'AC-3: result %j → no agent message in the stream',
    async value => {
      const result = await readIterationOutcome(toLines(streamWith(value)), ENGINES.claude)

      expect(result.final).toBeUndefined()
      expect(result.detail).toMatch(/ — no agent message in the stream$/)
    },
  )

  it('full result wins over a bare next in the same message', async () => {
    const text =
      'next: { "step": "verify" }\n```json\n{"status":"ok","next":{"step":"verify"}}\n```'
    const result = await readIterationOutcome(toLines(streamWith(text)), ENGINES.claude)

    expect(result.final).toMatchObject({ status: 'ok' })
  })
})

describe('readIterationOutcome — fail-closed', () => {
  it('fails when the stream carries no recognisable terminal event (AC7)', async () => {
    const result = await readFixture('claude-no-terminal.jsonl', 'claude')

    expect(result.outcome).toBe('failed')
    expect(result.detail).toContain('no terminal event')
  })

  it('fails on a truncated stream', async () => {
    const result = await readFixture('pi-truncated.jsonl', 'pi')

    expect(result.outcome).toBe('failed')
  })

  it('skips malformed lines and still reads the terminal event after them', async () => {
    const result = await readFixture('pi-malformed-lines.jsonl', 'pi')

    expect(result.outcome).toBe('success')
  })

  it('a zero exit code cannot rescue a stream with no terminal event', async () => {
    // The reader is given the stream ONLY: there is no exit-code parameter to pass, which is
    // the invariant this test pins (AC7 — the exit code is not in the decision path at all).
    expect(readIterationOutcome.length).toBe(2)
  })
})

describe('readIterationOutcome — continue-token', () => {
  it("carries pair-loop's continue-token out of the stream", async () => {
    const result = await readFixture('claude-success.jsonl', 'claude')

    expect(result.continueToken).toBe('pair-loop --root 212 --iteration 2')
  })

  it('carries it on a portable engine too', async () => {
    const result = await readFixture('pi-success.jsonl', 'pi')

    expect(result.continueToken).toBe('pair-loop --root 212 --iteration 5')
  })

  it('carries a token whose borrowed value is QUOTED (round 2, Major)', async () => {
    // The shape this PR's own amended contract declares (`--predicate "<text>"`) and the shape
    // round 1's quoting fix makes the driver render. Round 1's anchoring excluded `"` from the
    // capture, so this token did not match at all: the loop read "no token" and an unattended run
    // drove exactly ONE card, reporting success (AC4 lost, silently).
    const result = await readFixture('claude-quoted-predicate-token.jsonl', 'claude')

    expect(result.outcome).toBe('success')
    expect(result.continueToken).toBe(
      'pair-loop --root 212 --predicate "tag:risk:red ⇒ Done" --iteration 2',
    )
  })

  it('ignores the DOCUMENTED template echoed in a transcript (round 1, finding 5)', async () => {
    // pair-loop's own SKILL.md contains the literal line
    // `CONTINUE-TOKEN: pair-loop [--root <id>] [--predicate "<text>"] --iteration <n+1>`.
    // An agent that reads or quotes that file echoes it into the stream; an unanchored match then
    // invented a token and the loop kept re-invoking to the cap.
    const result = await readFixture('claude-echoed-skill-doc.jsonl', 'claude')

    expect(result.outcome).toBe('success')
    expect(result.continueToken).toBeUndefined()
  })

  it('ignores a mention that is not at the start of its own line', async () => {
    const result = await readFixture('claude-inline-mention.jsonl', 'claude')

    expect(result.continueToken).toBeUndefined()
  })

  it('takes the MOST RECENT token when a report quotes an earlier one (deliberate)', async () => {
    // A recap of the previous iteration, then this iteration's real token. Re-invoking the stale
    // one would replay a card the run already handled, so last-wins is the intended order.
    const stream = (async function* () {
      yield `${JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Previously:\nCONTINUE-TOKEN: pair-loop --iteration 2' },
            { type: 'text', text: 'Now:\nCONTINUE-TOKEN: pair-loop --iteration 3' },
          ],
        },
      })}\n`
      yield `${JSON.stringify({ type: 'result', subtype: 'success' })}\n`
    })()

    const result = await readIterationOutcome(toLines(stream), ENGINES.claude)

    expect(result.continueToken).toBe('pair-loop --iteration 3')
  })

  it('reports no token when the skill printed none (it reported itself finished)', async () => {
    const result = await readFixture('opencode-success.jsonl', 'opencode')

    expect(result.continueToken).toBeUndefined()
  })
})

describe('toLines', () => {
  it('splits across chunk boundaries and yields a trailing partial line', async () => {
    const chunks = (async function* () {
      yield '{"a":1}\n{"b'
      yield '":2}\n{"c":3'
    })()

    const lines: string[] = []
    for await (const line of toLines(chunks)) lines.push(line)

    expect(lines).toEqual(['{"a":1}', '{"b":2}', '{"c":3'])
  })

  it('handles CRLF streams', async () => {
    const chunks = (async function* () {
      yield '{"a":1}\r\n{"b":2}\r\n'
    })()

    const lines: string[] = []
    for await (const line of toLines(chunks)) lines.push(line)

    expect(lines).toEqual(['{"a":1}', '{"b":2}'])
  })

  it('accepts byte chunks, as a child process delivers them', async () => {
    const chunks = (async function* () {
      yield Buffer.from('{"a":1}\n')
    })()

    const lines: string[] = []
    for await (const line of toLines(chunks)) lines.push(line)

    expect(lines).toEqual(['{"a":1}'])
  })
})

/**
 * The skill (pair-loop.js `renderContinueToken`) single-quotes EVERY value, an embedded quote as
 * `'\\''`. Reproduced verbatim here: the workflow file is a sandboxed script, not importable.
 */
const shellQuote = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`
const skillToken = (parts: { predicate: string; filter?: string }) =>
  `pair-loop${parts.filter ? ` --filter ${shellQuote(parts.filter)}` : ''} --predicate ${shellQuote(parts.predicate)} --iteration 3`

async function readToken(token: string) {
  const stream = (async function* () {
    yield `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `LOOP RUN: done\n\nCONTINUE-TOKEN: ${token}` }] } })}\n`
    yield `${JSON.stringify({ type: 'result', subtype: 'success' })}\n`
  })()
  return readIterationOutcome(toLines(stream), ENGINES.claude)
}

describe('readIterationOutcome — single-quoted continue-token (skill form)', () => {
  it.each([
    ['angle brackets in a single-quoted predicate', { predicate: 'tag:a<b> ⇒ Done' }],
    [
      'tricky filter plus angle predicate',
      { filter: `it's $HOME \`x\` "q"; a b`, predicate: 'tag:a<b> ⇒ Done' },
    ],
  ])('accepts %s', async (_c, parts) => {
    const token = skillToken(parts)
    expect((await readToken(token)).continueToken).toBe(token)
  })

  it('still refuses an unquoted placeholder', async () => {
    expect((await readToken('pair-loop --root <card> --iteration 2')).continueToken).toBeUndefined()
  })
})

describe('readIterationOutcome — onEvent (US-491)', () => {
  it('hands every decoded event to the observer, terminal event included, skipping malformed lines', async () => {
    const content = readFileSync(join(__dirname, '__fixtures__', 'claude-success.jsonl'), 'utf-8')
    const expected = content
      .split('\n')
      .map(line => line.trim())
      .filter(line => {
        if (line.length === 0) return false
        try {
          JSON.parse(line)
          return true
        } catch {
          return false
        }
      })
    const seen: unknown[] = []
    const lines = (async function* () {
      yield 'not json'
      yield* content.split('\n')
    })()

    const result = await readIterationOutcome(lines, ENGINES.claude, payload => seen.push(payload))

    expect(result.outcome).toBe('success')
    expect(seen.length).toBe(expected.length)
    expect(seen.at(-1)).toEqual(JSON.parse(expected.at(-1)!))
  })
})

describe('truthful outcome — a HALT, a cut or a kill is never success (US-573 AC6)', () => {
  it('a workflow loop-end HALT under a `result.subtype: success` turn is reported halted, not success', async () => {
    const result = await readFixture('claude-workflow-halt.jsonl', 'claude')
    expect(result.outcome).toBe('failed')
    expect(result.cause).toBe('halted')
    expect(result.detail).toMatch(/^halted: audit write/)
  })

  it('events seen but no loop-end when the engine turn ended ⇒ the background workflow was cut', async () => {
    const result = await readFixture('claude-workflow-cut.jsonl', 'claude')
    expect(result.outcome).toBe('failed')
    expect(result.cause).toBe('cut')
    expect(result.detail).toMatch(/cut/)
  })

  it('no event at all, but the final text carries the workflow HALT message ⇒ halted (fallback)', async () => {
    const lines = (async function* () {
      yield '{"type":"result","subtype":"success","result":"pair-loop: HALT — no `filter` resolved"}'
    })()
    const result = await readIterationOutcome(lines, ENGINES.claude)
    expect(result.outcome).toBe('failed')
    expect(result.cause).toBe('halted')
    expect(result.detail).toContain('no `filter` resolved')
  })

  it('a completed workflow under a success turn stays success; legacy fixtures are unchanged', async () => {
    expect((await readFixture('claude-workflow-events.jsonl', 'claude')).outcome).toBe('success')
    const legacy = await readFixture('claude-success.jsonl', 'claude')
    expect(legacy.outcome).toBe('success')
    expect(legacy.cause).toBeUndefined()
  })
})

describe('stream-reader-repeat-events', () => {
  /** One claude tool_result stream event carrying ONE workflow log line. */
  const toolResult = (event: Record<string, unknown>) =>
    JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 't1', content: runEventLine(event) }],
      },
    })

  const RESULT = JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'done',
  })

  /** One claude tool_result stream event whose content carries the SAME line in two text blocks. */
  const toolResultTwice = (event: Record<string, unknown>) =>
    JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 't1',
            content: [
              { type: 'text', text: runEventLine(event) },
              { type: 'text', text: runEventLine(event) },
            ],
          },
        ],
      },
    })

  /** The claude terminal result whose final text re-quotes `event`. */
  const resultQuoting = (event: Record<string, unknown>) =>
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: `LOOP RUN done\n${runEventLine(event)}`,
    })

  const codexItem = (event: Record<string, unknown>) =>
    JSON.stringify({
      type: 'item.completed',
      item: {
        id: 'i1',
        type: 'command_execution',
        command: 'pair-loop',
        aggregated_output: runEventLine(event),
        exit_code: 0,
      },
    })

  const piMessage = (event: Record<string, unknown>) =>
    JSON.stringify({
      type: 'message_end',
      message: {
        role: 'assistant',
        stopReason: 'endTurn',
        content: [{ type: 'text', text: runEventLine(event) }],
      },
    })

  const piAssistant = (event: Record<string, unknown>) => ({
    role: 'assistant',
    stopReason: 'endTurn',
    content: [{ type: 'text', text: runEventLine(event) }],
  })

  /** pi 0.84.3 re-quotes a message's content in turn_end (message + toolResults) after message_end. */
  const piTurnEnd = (event: Record<string, unknown>) =>
    JSON.stringify({ type: 'turn_end', message: piAssistant(event), toolResults: [] })

  /** pi 0.84.3 agent_end carries every message of the run again. */
  const piAgentEnd = (events: Record<string, unknown>[]) =>
    JSON.stringify({ type: 'agent_end', messages: events.map(piAssistant), willRetry: false })

  async function read(lines: string[], engine: EngineId = 'claude') {
    const events: RunEvent[] = []
    const stream = (async function* () {
      yield* lines
    })()
    const result = await readIterationOutcome(stream, ENGINES[engine], undefined, e =>
      events.push(e),
    )
    return { events, result }
  }

  describe('r0-1: a re-entered stage or a repeated card-end is a new event, not a duplicate', () => {
    it('W-r0-1a: review re-entered after fix 1/3 with an identical body is relayed again', async () => {
      const { events, result } = await read([
        toolResult({ event: 'stage', card: '9', stage: 'implement' }),
        toolResult({ event: 'stage', card: '9', stage: 'review', pr: 9 }),
        toolResult({ event: 'stage', card: '9', stage: 'fix 1/3', pr: 9 }),
        toolResult({ event: 'stage', card: '9', stage: 'review', pr: 9 }),
        RESULT,
      ])
      expect(events.map(e => e.stage)).toEqual(['implement', 'review', 'fix 1/3', 'review'])
      expect(result.runEvents).toBe(4)
    })

    it('W-r0-1b: an identical card-start/card-end in a later loop iteration is relayed again', async () => {
      const { events, result } = await read([
        toolResult({ event: 'loop-start' }),
        toolResult({ event: 'iteration', iteration: 0 }),
        toolResult({ event: 'card-start', card: '7', title: 't' }),
        toolResult({ event: 'card-end', card: '7', status: 'failed', reason: 'x' }),
        toolResult({ event: 'iteration', iteration: 1 }),
        toolResult({ event: 'card-start', card: '7', title: 't' }),
        toolResult({ event: 'card-end', card: '7', status: 'failed', reason: 'x' }),
        toolResult({ event: 'loop-end', status: 'completed', reason: 'done' }),
        RESULT,
      ])
      expect(events.map(e => e.event)).toEqual([
        'loop-start',
        'iteration',
        'card-start',
        'card-end',
        'iteration',
        'card-start',
        'card-end',
        'loop-end',
      ])
      expect(result.runEvents).toBe(8)
    })

    it('C-r0-1a: distinct stage bodies are each relayed once, in order', async () => {
      const { events } = await read([
        toolResult({ event: 'stage', card: '9', stage: 'implement' }),
        toolResult({ event: 'stage', card: '9', stage: 'review', pr: 9 }),
        RESULT,
      ])
      expect(events.map(e => e.stage)).toEqual(['implement', 'review'])
    })
  })

  describe('r0-1: the re-entry rule holds on every engine channel, not only claude tool_result', () => {
    it('W-r0-1d: codex — review re-entered in a later item.completed is relayed again', async () => {
      const { events, result } = await read(
        [
          codexItem({ event: 'stage', card: '9', stage: 'review', pr: 9 }),
          codexItem({ event: 'stage', card: '9', stage: 'fix 1/3', pr: 9 }),
          codexItem({ event: 'stage', card: '9', stage: 'review', pr: 9 }),
          JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1 } }),
        ],
        'codex',
      )
      expect(events.map(e => e.stage)).toEqual(['review', 'fix 1/3', 'review'])
      expect(result.runEvents).toBe(3)
    })

    it('W-r0-1e: pi — review re-entered in a later message_end is relayed again', async () => {
      const { events, result } = await read(
        [
          piMessage({ event: 'stage', card: '9', stage: 'review', pr: 9 }),
          piMessage({ event: 'stage', card: '9', stage: 'fix 1/3', pr: 9 }),
          piMessage({ event: 'stage', card: '9', stage: 'review', pr: 9 }),
          JSON.stringify({ type: 'agent_end', messages: [], willRetry: false }),
          JSON.stringify({ type: 'agent_settled' }),
        ],
        'pi',
      )
      expect(events.map(e => e.stage)).toEqual(['review', 'fix 1/3', 'review'])
      expect(result.runEvents).toBe(3)
    })
  })

  describe('r0-1: pi re-quotes each message in later aggregate events (turn_end, agent_end)', () => {
    it('C-r0-1e: pi — one stage in message_end, turn_end and agent_end is relayed once', async () => {
      const review = { event: 'stage', card: '9', stage: 'review', pr: 9 }
      const { events, result } = await read(
        [
          piMessage(review),
          piTurnEnd(review),
          piAgentEnd([review]),
          JSON.stringify({ type: 'agent_settled' }),
        ],
        'pi',
      )
      expect(events.map(e => e.stage)).toEqual(['review'])
      expect(result.runEvents).toBe(1)
    })

    it('W-r0-1f: pi — review, fix 1/3, review each re-quoted by turn_end and agent_end are relayed 3 times', async () => {
      const review = { event: 'stage', card: '9', stage: 'review', pr: 9 }
      const fix = { event: 'stage', card: '9', stage: 'fix 1/3', pr: 9 }
      const { events, result } = await read(
        [
          piMessage(review),
          piTurnEnd(review),
          piMessage(fix),
          piTurnEnd(fix),
          piMessage(review),
          piTurnEnd(review),
          piAgentEnd([review, fix, review]),
          JSON.stringify({ type: 'agent_settled' }),
        ],
        'pi',
      )
      expect(events.map(e => e.stage)).toEqual(['review', 'fix 1/3', 'review'])
      expect(result.runEvents).toBe(3)
    })
  })

  describe('r0-1: a body quoted twice in ONE event, or re-quoted in the final text, stays one event', () => {
    it('C-r0-1c: a card-end re-quoted in the claude result text is relayed once', async () => {
      const end = { event: 'card-end', card: '7', status: 'merged', pr: 7 }
      const { events, result } = await read([toolResult(end), resultQuoting(end)])
      expect(events.map(e => [e.event, e.card])).toEqual([['card-end', '7']])
      expect(result.runEvents).toBe(1)
    })

    it('W-r0-1c: a re-entered review re-quoted in the result text is relayed for the re-entry only', async () => {
      const { events, result } = await read([
        toolResult({ event: 'stage', card: '9', stage: 'review', pr: 9 }),
        toolResult({ event: 'stage', card: '9', stage: 'fix 1/3', pr: 9 }),
        toolResult({ event: 'stage', card: '9', stage: 'review', pr: 9 }),
        resultQuoting({ event: 'stage', card: '9', stage: 'review', pr: 9 }),
      ])
      expect(events.map(e => e.stage)).toEqual(['review', 'fix 1/3', 'review'])
      expect(result.runEvents).toBe(3)
    })

    it('C-r0-1d: the same stage line in two fields of one tool_result is relayed once', async () => {
      const { events, result } = await read([
        toolResultTwice({ event: 'stage', card: '9', stage: 'review', pr: 9 }),
        RESULT,
      ])
      expect(events.map(e => e.stage)).toEqual(['review'])
      expect(result.runEvents).toBe(1)
    })
  })

  /** The whole run as PAIR_EVENT lines in ONE string: review, fix 1/3, review. */
  const REENTERED = [
    { event: 'stage', card: '9', stage: 'review', pr: 9 },
    { event: 'stage', card: '9', stage: 'fix 1/3', pr: 9 },
    { event: 'stage', card: '9', stage: 'review', pr: 9 },
  ]
  const reenteredText = REENTERED.map(e => runEventLine(e)).join('\n')

  describe("r0-1: a stage re-entered WITHIN one decoded event's multi-line text is relayed again", () => {
    it('W-r0-1g: claude — one tool_result string carrying review, fix 1/3, review', async () => {
      const { events, result } = await read([
        JSON.stringify({
          type: 'user',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 't1', content: reenteredText }],
          },
        }),
        RESULT,
      ])
      expect(events.map(e => e.stage)).toEqual(['review', 'fix 1/3', 'review'])
      expect(result.runEvents).toBe(3)
    })

    it('W-r0-1h: codex — one item.completed aggregated_output carrying review, fix 1/3, review', async () => {
      const { events, result } = await read(
        [
          JSON.stringify({
            type: 'item.completed',
            item: {
              id: 'i1',
              type: 'command_execution',
              command: 'pair-loop',
              aggregated_output: reenteredText,
              exit_code: 0,
            },
          }),
          JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1 } }),
        ],
        'codex',
      )
      expect(events.map(e => e.stage)).toEqual(['review', 'fix 1/3', 'review'])
      expect(result.runEvents).toBe(3)
    })

    it('W-r0-1i: pi — one message_end text carrying review, fix 1/3, review, re-quoted by turn_end and agent_end', async () => {
      const message = {
        role: 'assistant',
        stopReason: 'endTurn',
        content: [{ type: 'text', text: reenteredText }],
      }
      const { events, result } = await read(
        [
          JSON.stringify({ type: 'message_end', message }),
          JSON.stringify({ type: 'turn_end', message, toolResults: [] }),
          JSON.stringify({ type: 'agent_end', messages: [message], willRetry: false }),
          JSON.stringify({ type: 'agent_settled' }),
        ],
        'pi',
      )
      expect(events.map(e => e.stage)).toEqual(['review', 'fix 1/3', 'review'])
      expect(result.runEvents).toBe(3)
    })
  })
})

describe('codex-live-reader', () => {
  /** US-603 r0-1: the recorded live `codex exec --json` run is consumed, and the adapter no longer calls it pending. */

  const live = readFileSync(join(__dirname, '__fixtures__', 'codex-0.166-live.jsonl'), 'utf-8')

  describe('codex-0.166-live fixture', () => {
    it('reader-ends-live-run-as-success', async () => {
      const result = await readIterationOutcome(
        toLines(
          (async function* () {
            yield live
          })(),
        ),
        ENGINES.codex,
      )
      expect(result.outcome).toBe('success')
    })
  })
})

describe('final-text', () => {
  /** US-652 (AC-4): the agent's final message, as one decoded stream event carries it. */
  describe('finalTextOf', () => {
    it.each([
      [
        "claude's terminal event carries the final text",
        'claude',
        { type: 'result', subtype: 'success', result: 'the final message' },
        'the final message',
      ],
      [
        "codex's agent message is the final text",
        'codex',
        { type: 'item.completed', item: { type: 'agent_message', text: 'the final message' } },
        'the final message',
      ],
      [
        "codex's terminal event carries none",
        'codex',
        { type: 'turn.completed', usage: {} },
        undefined,
      ],
      [
        'an event that is neither carries none',
        'claude',
        { type: 'assistant', message: { content: 'working' } },
        undefined,
      ],
    ] as const)('%s', (_name, engine, payload, text) => {
      expect(finalTextOf(ENGINES[engine], payload)).toBe(text)
    })
  })
})

describe('codex-agent-message', () => {
  /** US-603 — codex's final text is its LAST agent message; `turn.completed` carries only usage. */

  const lines = (text: string) =>
    toLines(
      (async function* () {
        yield text
      })(),
    )
  const fixture = (name: string) => readFileSync(join(__dirname, '__fixtures__', name), 'utf-8')
  const stream = (...events: unknown[]) => events.map(e => JSON.stringify(e)).join('\n')
  const message = (text: string) => ({
    type: 'item.completed',
    item: { id: 'i', type: 'agent_message', text },
  })
  const completed = { type: 'turn.completed', usage: { input_tokens: 1 } }

  describe('AC1: final result from the last agent message', () => {
    it('sets final from the LAST message, ignoring earlier messages and tool output', async () => {
      const result = await readIterationOutcome(
        lines(fixture('codex-stage-agent-messages.jsonl')),
        ENGINES.codex,
      )
      expect(result.outcome).toBe('success')
      expect(result.final).toEqual({ status: 'ok', next: { step: 'verify' } })
    })

    it('a turn.failed still fails the iteration', async () => {
      const result = await readIterationOutcome(
        lines(
          stream(message('{"status":"ok"}'), { type: 'turn.failed', error: { message: 'boom' } }),
        ),
        ENGINES.codex,
      )
      expect(result.outcome).toBe('failed')
      expect(result.detail).toContain('boom')
    })

    it('other engines keep their resultField path', async () => {
      const result = await readIterationOutcome(
        lines(stream({ type: 'result', subtype: 'success', result: '{"status":"ok"}' })),
        ENGINES.claude,
      )
      expect(result.final).toEqual({ status: 'ok' })
    })
  })

  describe('AC3: failure detail', () => {
    it('carries the ~500 char tail of the last agent message', async () => {
      const long = 'HEAD' + 'x'.repeat(600) + 'TAIL'
      const result = await readIterationOutcome(
        lines(stream(message(long), completed)),
        ENGINES.codex,
      )
      expect(result.final).toBeUndefined()
      expect(result.detail).toContain('TAIL')
      expect(result.detail).not.toContain('HEAD')
      expect(result.detail).toContain('x'.repeat(400))
    })

    it('says so when there is no agent message', async () => {
      const result = await readIterationOutcome(lines(stream(completed)), ENGINES.codex)
      expect(result.detail).toContain('no agent message')
    })
  })

  describe('AC4: stdin noise', () => {
    it('is dropped from the codex relay, other lines kept', async () => {
      const logged: string[] = []
      const spy = vi.spyOn(console, 'log').mockImplementation((l: string) => void logged.push(l))
      try {
        const chunk = async function* () {
          yield 'Reading additional input from stdin...\nreal warning\n'
        }
        await relayLines(chunk(), 'codex')
        await relayLines(chunk(), 'claude')
      } finally {
        spy.mockRestore()
      }
      expect(logged).toEqual([
        'real warning',
        'Reading additional input from stdin...',
        'real warning',
      ])
    })
  })

  describe('AC5/AC6: adapter', () => {
    it.each(['xhigh', 'max'])('passes %s through unclamped', level => {
      expect(ENGINES.codex.effortArgs?.(level)).toEqual(['-c', `model_reasoning_effort=${level}`])
    })
    it('names codex 0.166.0', () => {
      expect(ENGINES.codex.verifiedAgainst).toContain('0.166.0')
    })
  })
})
