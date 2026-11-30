// #706: the generic Claude Workflow wrapper, with a mocked `agent()` standing in for the relay and the steps.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const source = readFileSync(new URL('./pair-workflow-run.js', import.meta.url), 'utf8').replace(/^export /m, '')

const run = (args, agent) =>
  new AsyncFunction('args', 'agent', 'parallel', 'log', source)(
    args,
    agent,
    thunks => Promise.all(thunks.map(t => t())),
    () => {},
  )

const stdout = json => ({ exit: 0, stdout: JSON.stringify(json), stderr: '' })
const packet = (id, extra = {}) => ({
  id,
  attempt: 1,
  message: `MESSAGE ${id} unchanged`,
  interactive: false,
  settings: { engine: 'claude', model: 'sonnet', effort: 'high' },
  ...extra,
})

// A fake of the shared script: `nexts` is the sequence of `next` replies per card.
function harness({ nexts, open = {}, relayReply }) {
  const calls = { relay: [], steps: [] }
  const queue = new Map()
  let live = 0
  let peak = 0
  const agent = async (prompt, opts) => {
    if (!opts.schema) {
      calls.steps.push({ prompt, opts })
      live++
      peak = Math.max(peak, live)
      await new Promise(r => setImmediate(r))
      live--
      return `final of ${opts.label}`
    }
    const command = prompt.split('\n').find(l => l.startsWith('node '))
    calls.relay.push({ command, prompt, opts })
    if (relayReply) {
      const custom = relayReply(command, calls.relay.length)
      if (custom !== undefined) return custom
    }
    const [, verb, target] = command.match(/workflow\.mjs (\w+) (\S+)/)
    const card = verb === 'start' ? command.match(/--card (\d+)/)[1] : target.replace(/^run-/, '')
    if (verb === 'start') return stdout({ runId: `run-${card}`, lease: `lease-${card}`, status: 'started', ...open })
    if (verb === 'stop') return stdout({ stopped: true })
    if (verb === 'record') return stdout({ status: 'ok' })
    if (!queue.has(card)) queue.set(card, [...nexts])
    return stdout(queue.get(card).shift())
  }
  return { agent, calls, peak: () => peak }
}

const done = { run: 'done', ready: [] }

test('AC-1/2/5/10: loops start → next → step → record to done, message unchanged, host and labels set, no usage passed', async () => {
  const h = harness({ nexts: [{ run: 'running', ready: [packet('s1')] }, done] })
  const result = await run({ workflow: 'any-flow', card: '42' }, h.agent)
  assert.deepEqual(result.cards.map(c => [c.card, c.state]), [['42', 'done']])
  const [start] = h.calls.relay
  assert.match(start.command, /start any-flow --card 42 --engine claude --host claude-workflow$/)
  assert.deepEqual([start.opts.model, start.opts.effort], ['haiku', 'low'])
  assert.deepEqual(h.calls.steps.map(s => [s.prompt, s.opts.label, s.opts.model, s.opts.effort]), [
    ['MESSAGE s1 unchanged', '#42 s1', 'sonnet', 'high'],
  ])
  const record = h.calls.relay.find(r => r.command.includes(' record '))
  assert.match(record.command, /record run-42 s1 --lease lease-42 --attempt 1 --model sonnet --result - <<'PAIR_RESULT_EOF'$/)
  assert.ok(record.prompt.includes('final of #42 s1'))
  assert.ok(!record.command.includes('--usage'))
})

test('AC-2: a null relay reply is retried once, then the card stops relay-failed without recording', async () => {
  const h = harness({
    nexts: [{ run: 'running', ready: [packet('s1')] }],
    relayReply: command => (command.includes(' next ') ? null : undefined),
  })
  const result = await run({ workflow: 'any-flow', card: '42' }, h.agent)
  assert.equal(result.cards[0].state, 'failed')
  assert.match(result.cards[0].reason, /relay-failed/)
  assert.equal(h.calls.relay.filter(r => r.command.includes(' next ')).length, 2)
  assert.equal(h.calls.relay.some(r => r.command.includes(' record ')), false)
})

test('AC-2: a malformed relay reply never reaches record', async () => {
  const h = harness({
    nexts: [],
    relayReply: command => (command.includes(' next ') ? { exit: 0, stdout: 'not json', stderr: '' } : undefined),
  })
  const result = await run({ workflow: 'any-flow', card: '42' }, h.agent)
  assert.match(result.cards[0].reason, /relay-failed/)
  assert.equal(h.calls.steps.length, 0)
})

test('AC-3: the source holds no step id, kind or workflow literal', () => {
  for (const literal of ["'quick'", "'delivery'", "'gate'", "'approval'", "'merge'", "'generic'"])
    assert.equal(source.includes(literal), false, literal)
})

test('AC-9: a bad card or workflow name is rejected before any agent is spawned', async () => {
  let spawned = 0
  const agent = async () => (spawned++, null)
  for (const bad of [{ workflow: 'ok', card: '4 2' }, { workflow: 'ok', card: '42; rm -rf /' }, { workflow: 'Bad Name', card: '42' }, { workflow: 'ok', cards: ['42', 'x'] }])
    await assert.rejects(run(bad, agent))
  assert.equal(spawned, 0)
})

test('AC-4: parallel caps concurrent cards; policyText sets the default, else 1; ready steps launch together', async () => {
  const cards = ['1', '2', '3', '4']
  const nexts = [{ run: 'running', ready: [packet('a'), packet('b')] }, done]
  const capped = harness({ nexts })
  await run({ workflow: 'any-flow', cards, parallel: 2 }, capped.agent)
  assert.equal(capped.peak(), 4) // 2 cards × 2 concurrent ready steps
  const byDefault = harness({ nexts: [{ run: 'running', ready: [packet('a')] }, done] })
  await run({ workflow: 'any-flow', cards, policyText: '# x\n\n## Max Parallelism\n\n3\n' }, byDefault.agent)
  assert.equal(byDefault.peak(), 3)
  const single = harness({ nexts: [{ run: 'running', ready: [packet('a')] }, done] })
  await run({ workflow: 'any-flow', cards }, single.agent)
  assert.equal(single.peak(), 1)
})

test('AC-6: an interactive step or a pending approval parks needs-human with the resume command and launches nothing', async () => {
  for (const reply of [{ run: 'running', ready: [packet('talk', { interactive: true })] }, { run: 'parked', ready: [], approval: { question: 'ok?' } }]) {
    const h = harness({ nexts: [reply] })
    const [card] = (await run({ workflow: 'any-flow', card: '42' }, h.agent)).cards
    assert.equal(card.state, 'parked')
    assert.match(card.reason, /needs-human/)
    assert.match(card.resume, /pair-cli run any-flow --card 42 --run-id run-42/)
    assert.equal(h.calls.steps.length, 0)
    assert.ok(h.calls.relay.some(r => r.command.includes(' stop ')))
  }
})

test('AC-7: another engine stops the card with pair run; an unsettable model runs on the session model, announced', async () => {
  const other = harness({ nexts: [{ run: 'running', ready: [packet('s1', { settings: { engine: 'codex', model: 'gpt-5' } })] }] })
  const [stopped] = (await run({ workflow: 'any-flow', card: '42' }, other.agent)).cards
  assert.match(stopped.reason, /run pair-cli run any-flow --card 42/)
  assert.equal(other.calls.steps.length, 0)

  const h = harness({ nexts: [{ run: 'running', ready: [packet('s1', { settings: { engine: 'claude', model: 'gpt-5', effort: 'low' } })] }, done] })
  const [card] = (await run({ workflow: 'any-flow', card: '42' }, h.agent)).cards
  assert.equal(h.calls.steps[0].opts.model, undefined)
  assert.equal(h.calls.steps[0].opts.effort, 'low')
  assert.match(card.notes[0], /gpt-5.*session model/)
  assert.doesNotMatch(h.calls.relay.find(r => r.command.includes(' record ')).command, /--model/)
})

test('AC-5: a failed run reports reason and resume command; a held card stops without launching', async () => {
  const h = harness({ nexts: [{ run: 'failed', ready: [], events: [{ step: 's1', state: 'failed', summary: 'tests red' }] }] })
  const [failed] = (await run({ workflow: 'any-flow', card: '42' }, h.agent)).cards
  assert.deepEqual([failed.state, failed.reason], ['failed', 's1: tests red'])
  assert.match(failed.resume, /--run-id run-42/)

  const held = harness({ nexts: [], relayReply: command => (command.includes(' start ') ? { exit: 1, stdout: '', stderr: '{"error":"run-locked: pid 9"}' } : undefined) })
  const [lockedCard] = (await run({ workflow: 'any-flow', card: '42' }, held.agent)).cards
  assert.match(lockedCard.reason, /run-locked/)
  assert.equal(held.calls.steps.length, 0)
})
