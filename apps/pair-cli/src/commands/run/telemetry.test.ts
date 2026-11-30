import { expect, it } from 'vitest'
import { observeEngineEvent } from './telemetry'

it('AC-1: preserves codex session, model and measured token fields', () => {
  let observed = observeEngineEvent({}, 'codex', { type: 'thread.started', thread_id: 'thread-1' })
  observed = observeEngineEvent(observed, 'codex', {
    type: 'turn.completed',
    usage: {
      input_tokens: 100,
      cached_input_tokens: 30,
      output_tokens: 12,
      reasoning_output_tokens: 4,
    },
  })
  expect(observed).toEqual({
    sessionId: 'thread-1',
    tokens: { freshIn: 70, cachedIn: 30, out: 12, reasoning: 4 },
  })
})

it('AC-1: unknown usage remains not measured for claude and pi', () => {
  expect(observeEngineEvent({}, 'claude', { type: 'system', session_id: 'claude-1' })).toEqual({
    sessionId: 'claude-1',
    tokens: 'not measured',
  })
  expect(observeEngineEvent({}, 'pi', { sessionId: 'pi-1' })).toEqual({
    sessionId: 'pi-1',
    tokens: 'not measured',
  })
})

it('AC-1: uses claude aggregate usage and sums pi assistant messages', () => {
  expect(
    observeEngineEvent({}, 'claude', {
      type: 'result',
      usage: {
        input_tokens: 5,
        cache_read_input_tokens: 20,
        output_tokens: 3,
      },
    }).tokens,
  ).toEqual({ freshIn: 5, cachedIn: 20, out: 3, reasoning: 'not measured' })
  const first = observeEngineEvent({}, 'pi', {
    type: 'message_end',
    message: {
      role: 'assistant',
      usage: { input: 4, cacheRead: 7, output: 2 },
    },
  })
  expect(
    observeEngineEvent(first, 'pi', {
      type: 'message_end',
      message: {
        role: 'assistant',
        usage: { input: 3, cacheRead: 1, output: 5 },
      },
    }).tokens,
  ).toEqual({ freshIn: 7, cachedIn: 8, out: 7, reasoning: 'not measured' })
})
