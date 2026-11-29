import { describe, expect, it, vi } from 'vitest'
import { InMemoryFileSystemService } from '@pair/content-ops/test-utils/in-memory-fs'
import type { SupervisorEvent } from '@pair/workflows'
import {
  createQuestion,
  readQuestion,
  waitForAnswer,
  type QuestionHost,
} from './supervisor-question'

const time = Date.parse('2026-11-28T12:00:00Z')
const event = {
  event: 'blocked',
  run: { id: 'run', workflow: 'quick', card: '627', step: 'implement', attempt: 1 },
  diagnosis: { status: 'blocked', summary: 'dirty' },
  history: [],
} as SupervisorEvent
const directive = {
  do: 'ask-human',
  question: 'Which fix?',
  options: ['clean', 'keep'],
  recommend: 'clean',
  note: 'dirty',
}
const fence = (value: unknown) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``

async function fixture() {
  const fs = new InMemoryFileSystemService({}, '/', '/')
  fs.mkdirSync('/run', { recursive: true })
  const host: QuestionHost = {
    fs,
    dir: '/run',
    card: '627',
    maintainer: 'rucka',
    now: () => time,
    sleep: async () => undefined,
    post: vi.fn(async () => ({})),
    comments: vi.fn(async () => []),
  }
  await createQuestion(host, event, directive)
  const question = readQuestion(host)!
  const payload = {
    schemaVersion: 1,
    kind: 'maintainer-decision',
    story: '627',
    block: question.block,
    choice: 'decide',
    reason: 'clean',
  }
  const row = {
    id: 1,
    authorLogin: 'rucka',
    authorIsUser: true,
    performedViaApp: false,
    createdAt: new Date(time + 1000).toISOString(),
    updatedAt: new Date(time + 1000).toISOString(),
    body: fence(payload),
  }
  return { host, question, payload, row }
}

describe('#737 T-5 decision authorization', () => {
  it.each([
    'wrong author',
    'edited',
    'malformed',
    'before question',
    'wrong block',
    'agent marker',
    'bot',
    'app',
  ])('ignores %s and accepts a later valid decision', async invalid => {
    const { host, question, payload, row } = await fixture()
    const bad = { ...row, id: 2, body: fence({ ...payload, reason: 'keep' }) }
    if (invalid === 'wrong author') bad.authorLogin = 'other'
    if (invalid === 'edited') bad.updatedAt = new Date(time + 2000).toISOString()
    if (invalid === 'malformed') bad.body = '```json\n{broken\n```'
    if (invalid === 'before question')
      bad.createdAt = bad.updatedAt = new Date(time - 1000).toISOString()
    if (invalid === 'wrong block')
      bad.body = fence({ ...payload, block: 'other.json@0123456789ab', reason: 'keep' })
    if (invalid === 'agent marker') bad.body = `<!-- pair-agent -->\n${bad.body}`
    if (invalid === 'bot') bad.authorIsUser = false
    if (invalid === 'app') bad.performedViaApp = true
    host.comments = vi.fn(async () => [bad, row])
    expect(await waitForAnswer(host, question)).toBe('clean')
    expect(host.fs.readFileSync('/run/events.jsonl')).toContain('human-answer-ignored')
  })

  it('accepts a valid scoped decide comment from the resolved maintainer', async () => {
    const { host, question, payload, row } = await fixture()
    row.body = fence({ ...payload, scope: { acs: ['AC-5'] } })
    host.comments = vi.fn(async () => [row])
    expect(await waitForAnswer(host, question)).toBe('clean')
  })

  it('waits for a maintainer response beyond the first two seconds (F-737-04)', async () => {
    const { host, question, row } = await fixture()
    let now = time
    host.now = () => now
    host.sleep = async ms => {
      now += ms
    }
    host.comments = vi.fn(async () => (now >= time + 3000 ? [row] : []))
    expect(await waitForAnswer(host, question)).toBe('clean')
  })

  it('retains the original reply deadline on resume (F-737-04)', async () => {
    const { host } = await fixture()
    let now = time + 30 * 60_000 - 1000
    host.now = () => now
    host.sleep = async ms => {
      now += ms
    }
    expect(await waitForAnswer(host, readQuestion(host)!)).toBeUndefined()
    expect(now).toBe(time + 30 * 60_000)
    expect(await waitForAnswer(host, readQuestion(host)!)).toBeUndefined()
    expect(now).toBe(time + 30 * 60_000)
  })

  it('matches GitHub logins case-insensitively', async () => {
    const { host, question, row } = await fixture()
    row.authorLogin = 'Rucka'
    host.comments = vi.fn(async () => [row])
    expect(await waitForAnswer(host, question)).toBe('clean')
  })
})

it('records an unchanged ignored comment once across polls (F-737-17)', async () => {
  const { host, question, row } = await fixture()
  let now = time
  host.now = () => now
  host.sleep = async ms => {
    now += ms
  }
  const ignored = { ...row, id: 2, authorLogin: 'other' }
  host.comments = vi.fn(async () => (now >= time + 90_000 ? [ignored, row] : [ignored]))
  expect(await waitForAnswer(host, question)).toBe('clean')
  const events = host.fs.readFileSync('/run/events.jsonl').trim().split('\n')
  expect(events.map(line => JSON.parse(line).event)).toEqual([
    'human-answer-ignored',
    'human-answer',
  ])
})
