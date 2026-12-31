import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { FileSystemService } from '@pair/content-ops'
import { RunLimitStop, type SupervisorEvent } from '@pair/workflows'
import type { RunLimitController } from './run-context'

export interface Question {
  block: string
  marker: string
  createdAt: string
  event: SupervisorEvent
  directive: Record<string, unknown>
  posted: boolean
  answer?: string
  resolved?: boolean
  result?: unknown
}

export interface QuestionHost {
  fs: FileSystemService
  dir: string
  card: string
  maintainer?: string
  limits?: Pick<RunLimitController, 'check' | 'remaining'>
  now(): number
  sleep(ms: number): Promise<void>
  post(input: { id: string; marker: string; body: string }): Promise<unknown>
  comments(input: { id: string }): Promise<unknown>
}
const file = (host: QuestionHost) => join(host.dir, 'supervisor-question.json')
const blockFile = (host: QuestionHost) => join(host.dir, 'supervisor-question-block.json')
export const readQuestion = (host: QuestionHost): Question | undefined => {
  if (!host.fs.existsSync(file(host))) return undefined
  const question = JSON.parse(host.fs.readFileSync(file(host))) as Question
  const content = host.fs.readFileSync(blockFile(host))
  const block = `supervisor-question-block.json@${createHash('sha256').update(content).digest('hex').slice(0, 12)}`
  const frozen = JSON.parse(content) as Pick<Question, 'event' | 'directive' | 'createdAt'>
  if (
    question.block !== block ||
    JSON.stringify([question.event, question.directive, question.createdAt]) !==
      JSON.stringify([frozen.event, frozen.directive, frozen.createdAt])
  )
    throw new Error('supervisor-question-invalid')
  return question
}
async function save(host: QuestionHost, question: Question) {
  const path = file(host)
  const temp = `${path}.${randomUUID()}.tmp`
  await host.fs.writeFile(temp, JSON.stringify(question))
  await host.fs.rename(temp, path)
}
export async function resolveQuestion(host: QuestionHost, question: Question) {
  question.resolved = true
  await save(host, question)
}
export async function saveQuestionResult(host: QuestionHost, question: Question, result: unknown) {
  question.result = result
  await save(host, question)
}
export async function createQuestion(
  host: QuestionHost,
  event: SupervisorEvent,
  directive: Record<string, unknown>,
) {
  const createdAt = new Date(host.now()).toISOString()
  const content = JSON.stringify({ event, directive, createdAt, nonce: randomUUID() })
  const block = `supervisor-question-block.json@${createHash('sha256').update(content).digest('hex').slice(0, 12)}`
  const question: Question = {
    block,
    marker: `<!-- pair-supervisor-question:${block} -->`,
    createdAt,
    event,
    directive,
    posted: false,
  }
  await host.fs.writeFile(blockFile(host), content)
  await save(host, question)
  await postQuestion(host, question)
}
async function postQuestion(host: QuestionHost, question: Question) {
  if (question.posted) return
  const template = {
    schemaVersion: 1,
    kind: 'maintainer-decision',
    story: host.card,
    block: question.block,
    choice: 'decide',
    reason: '<your answer>',
  }
  const body = `${question.marker}\n${String(question.directive['question'])}\nOptions: ${JSON.stringify(question.directive['options'] ?? [])}\nRecommendation: ${String(question.directive['recommend'] ?? '')}\nContext: ${String(question.directive['note'])}\nReply in a new comment:\n\`\`\`json\n${JSON.stringify(template, null, 2)}\n\`\`\``
  await host.post({ id: host.card, marker: question.marker, body })
  question.posted = true
  await save(host, question)
}
function originalAuthor(
  c: Record<string, unknown>,
  host: QuestionHost,
  question: Question,
): boolean {
  return (
    !!host.maintainer &&
    c['authorIsUser'] === true &&
    c['performedViaApp'] !== true &&
    typeof c['authorLogin'] === 'string' &&
    c['authorLogin'].toLowerCase() === host.maintainer.toLowerCase() &&
    typeof c['createdAt'] === 'string' &&
    c['createdAt'] === c['updatedAt'] &&
    Number.isFinite(Date.parse(c['createdAt'])) &&
    Date.parse(c['createdAt']) >= Date.parse(question.createdAt)
  )
}
const validScopeValues = (v: unknown, check: (s: string) => boolean) =>
  Array.isArray(v) && v.length > 0 && v.every(x => typeof x === 'string' && x.trim() && check(x))
const validScopePath = (x: string) =>
  !x.startsWith('/') &&
  !x.startsWith('-') &&
  !x
    .replace(/\/$/, '')
    .split('/')
    .some(s => !s || s === '.' || s === '..')
const validScopeKey = (key: string) => key === 'paths' || key === 'acs'
function validScope(s: unknown): boolean {
  return s === undefined || validPresentScope(s)
}
function validPresentScope(s: unknown): boolean {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return false
  const scope = s as Record<string, unknown>
  if (!Object.keys(scope).length || !Object.keys(scope).every(validScopeKey)) return false
  if (scope['acs'] !== undefined && !validScopeValues(scope['acs'], x => /^AC-[\w.-]+$/.test(x)))
    return false
  if (scope['paths'] !== undefined && !validScopeValues(scope['paths'], validScopePath))
    return false
  return true
}
const validStory = (story: unknown, card: string) =>
  ['string', 'number'].includes(typeof story) && String(story).trim() === card
function validDecision(
  p: Record<string, unknown>,
  host: QuestionHost,
  question: Question,
): boolean {
  if (
    Object.keys(p).some(
      k => !['schemaVersion', 'kind', 'story', 'block', 'choice', 'reason', 'scope'].includes(k),
    )
  )
    return false
  if (!validScope(p['scope'])) return false
  if (
    p['schemaVersion'] !== 1 ||
    p['kind'] !== 'maintainer-decision' ||
    !validStory(p['story'], host.card) ||
    p['block'] !== question.block
  )
    return false
  return (
    p['choice'] === 'decide' &&
    typeof p['reason'] === 'string' &&
    !!p['reason'].trim() &&
    p['reason'].length <= 2000
  )
}
function decision(body: string, host: QuestionHost, question: Question): string | undefined {
  if (body.includes('<!-- pair')) return
  const fences = [...body.matchAll(/```json[ \t]*\r?\n([\s\S]*?)```/g)]
  if (fences.length !== 1) return
  try {
    const p = JSON.parse(fences[0]![1]!) as Record<string, unknown>
    if (!p || Array.isArray(p) || !validDecision(p, host, question)) return
    return (p['reason'] as string).trim()
  } catch {
    return
  }
}
function answerOf(row: unknown, host: QuestionHost, question: Question): string | undefined {
  if (!row || typeof row !== 'object') return
  const c = row as Record<string, unknown>
  if (!originalAuthor(c, host, question) || typeof c['body'] !== 'string') return
  return decision(c['body'], host, question)
}
function ignoredComments(host: QuestionHost, path: string, block: string): Set<string> {
  if (!host.fs.existsSync(path)) return new Set()
  const ids = new Set<string>()
  for (const line of host.fs.readFileSync(path).split('\n')) {
    if (!line) continue
    const row = JSON.parse(line) as Record<string, unknown>
    if (
      row['event'] === 'human-answer-ignored' &&
      row['block'] === block &&
      typeof row['comment'] === 'string'
    )
      ids.add(row['comment'])
  }
  return ids
}

function appendQuestionEvent(host: QuestionHost, path: string, event: Record<string, unknown>) {
  const previous = host.fs.existsSync(path) ? host.fs.readFileSync(path) : ''
  return host.fs.writeFile(path, `${previous}${JSON.stringify(event)}\n`)
}

async function pollAnswer(host: QuestionHost, question: Question, path: string, seen: Set<string>) {
  const rows = await host.comments({ id: host.card })
  if (!Array.isArray(rows)) return undefined
  for (const row of rows) {
    const comment = createHash('sha256')
      .update(JSON.stringify(row) ?? '')
      .digest('hex')
    if (seen.has(comment)) continue
    const answer = answerOf(row, host, question)
    if (answer) {
      await appendQuestionEvent(host, path, { event: 'human-answer', answer })
      return answer
    }
    await appendQuestionEvent(host, path, {
      event: 'human-answer-ignored',
      block: question.block,
      comment,
    })
    seen.add(comment)
  }
  return undefined
}

/** Wait for the next poll, or less when a run limit is reached first. */
async function pause(host: QuestionHost, ms: number) {
  const { limits } = host
  if (!limits) return host.sleep(ms)
  const until = host.now() + ms
  // Another card can spend the shared budget meanwhile.
  while (host.now() < until && !limits.check())
    await host.sleep(Math.min(1000, until - host.now(), limits.remaining()))
}

export async function waitForAnswer(
  host: QuestionHost,
  question: Question,
): Promise<string | undefined> {
  await postQuestion(host, question)
  const deadline = Date.parse(question.createdAt) + 30 * 60_000
  const path = join(host.dir, 'events.jsonl')
  const seen = ignoredComments(host, path, question.block)
  while (true) {
    const limit = host.limits?.check()
    if (limit) throw new RunLimitStop(limit)
    const answer = await pollAnswer(host, question, path, seen)
    if (answer) {
      question.answer = answer
      await save(host, question)
      return answer
    }
    const remaining = deadline - host.now()
    if (remaining <= 0) return undefined
    await pause(host, Math.min(30_000, remaining))
  }
}
