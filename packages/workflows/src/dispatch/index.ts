import type { StepLaunch } from '../engine/types'
import { agentResultSchema, checkResult, type StepKind, type StepResult } from '../kinds'
import { textsOf, type JsonSchema } from '../schema'

/** How an engine is told to run a skill; the host passes its engine's own style, the package holds no engine table. */
export type InvocationStyle = 'slash' | 'instruction'

export interface MessageOptions {
  readonly style: InvocationStyle
  readonly worktree?: string | undefined
  /** The host's prompt-safety check; every value spliced into the message passes it. */
  readonly isSafeText: (value: string) => boolean
}

/** A schema, in the words the agent reads and the kind reference prints. */
export function describeType(schema: JsonSchema): string {
  if (schema.enum !== undefined) return schema.enum.map(one => JSON.stringify(one)).join(' | ')
  if (schema.type === 'array') return `array of ${describeType(schema.items ?? {})}`
  if (schema.type === 'object') {
    const fields = Object.entries(schema.properties ?? {})
    return fields.length === 0
      ? 'object'
      : `{ ${fields.map(([name, field]) => `${name}: ${describeType(field)}`).join(', ')} }`
  }
  const pattern = schema.pattern === undefined ? '' : ` matching ${schema.pattern}`
  return `${schema.type ?? 'any value'}${pattern}`
}

const fieldLines = (schema: JsonSchema, optional: (name: string) => boolean): string[] =>
  Object.entries(schema.properties ?? {}).map(
    ([name, field]) => `- ${name}: ${describeType(field)}${optional(name) ? ' (optional)' : ''}`,
  )

/** The fixed block that asks for the result, generated from the kind contract. */
export function resultBlock(kind: StepKind): string {
  const schema = agentResultSchema(kind)
  const common = fieldLines(schema, name => !schema.required?.includes(name))
  const outputs = fieldLines(kind.outputs, name => !kind.outputs.required?.includes(name))
  const required = kind.outputs.required ?? []
  return [
    'End your turn with one JSON object in a fenced `json` block with these fields:',
    ...common,
    ...outputs,
    ...(required.length > 0
      ? [
          `Required when status is "ok"${kind.rule === undefined ? '' : ' or "failed"'}: ${required.join(', ')}.`,
        ]
      : []),
    ...(kind.rule === undefined ? [] : [kind.rule.text]),
    ...Object.entries(kind.returns).map(([status, when]) => `- "${status}" — ${when}`),
  ].join('\n')
}

const render = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value)

function section(title: string, values: Readonly<Record<string, unknown>>): string[] {
  const lines = Object.entries(values).map(([name, value]) => `- ${name}: ${render(value)}`)
  return lines.length === 0 ? [] : ['', `${title}:`, ...lines]
}

/** Apply the host's metadata check to prose without treating Markdown whitespace as metadata. */
export function isSafeProse(value: string, isSafeText: MessageOptions['isSafeText']): boolean {
  return value.split(/[ \t]+|\r?\n/).every(part => part === '' || isSafeText(part))
}

export class UnsafeMessageError extends Error {}

function checkMessageText(step: StepLaunch, isSafeText: MessageOptions['isSafeText']): void {
  const unsafe = textsOf([step.uses, step.inputs, step.with, step.args])
    .map(([, text]) => text)
    .find(text => !isSafeText(text))
  if (unsafe !== undefined)
    throw new UnsafeMessageError(
      `unsafe-value: ${JSON.stringify(unsafe)} cannot be handed to an agent`,
    )
  for (const field of ['prompt', 'handoff', 'feedback'] as const) {
    const prose = field === 'prompt' ? step.prompt?.text : step[field]
    if (prose !== undefined && !isSafeProse(prose, isSafeText))
      throw new UnsafeMessageError(`unsafe-value: step ${field} cannot be handed to an agent`)
  }
}

const WORKFLOW_INSTRUCTIONS = 'Workflow instructions for this step:'

// A prompt-only step has no skill to invoke: the prompt is the instruction.
const invocationLines = (step: StepLaunch, style: InvocationStyle): string[] =>
  step.uses === '' ? [WORKFLOW_INSTRUCTIONS, step.prompt?.text ?? ''] : skillLines(step, style)

function skillLines({ uses, args, prompt }: StepLaunch, style: InvocationStyle): string[] {
  const pairs = Object.entries(args ?? {})
    .map(([name, value]) => `${name}=${/[\s"'\\]/.test(value) ? JSON.stringify(value) : value}`)
    .join(' ')
  const invocation =
    style === 'slash'
      ? `/${uses}${pairs ? ` ${pairs}` : ''}`
      : `Run the ${uses} skill.${pairs ? ` Arguments: ${pairs}` : ''}`
  if (prompt?.at === 'before') return [WORKFLOW_INSTRUCTIONS, prompt.text, '', invocation]
  if (prompt?.at === 'with') return [`${invocation} ${WORKFLOW_INSTRUCTIONS} ${prompt.text}`]
  return [invocation]
}

/**
 * The launch message places literal instructions relative to the invocation, then appends any
 * predecessor handoff and ends with the kind's result block.
 */
export function buildMessage(step: StepLaunch, kind: StepKind, options: MessageOptions): string {
  checkMessageText(step, options.isSafeText)
  const { prompt, handoff } = step
  const instructions = [
    ...(step.interactive === true ? [] : ['Execution mode: unattended.']),
    ...(kind.handoff === undefined ? [] : [`Handoff: ${kind.handoff}.`]),
  ]
  return [
    ...invocationLines(step, options.style),
    ...(options.worktree === undefined
      ? []
      : [`Use ${JSON.stringify(options.worktree)} as the working directory for this step.`]),
    ...section('Inputs', step.inputs),
    ...section('Options', step.with),
    ...(instructions.length === 0 ? [] : ['', ...instructions]),
    ...(prompt?.at === 'after' && step.uses !== '' ? ['', WORKFLOW_INSTRUCTIONS, prompt.text] : []),
    ...(step.feedback === undefined
      ? []
      : ['', 'Your previous result was rejected. Fix these and answer again:', step.feedback]),
    ...(handoff ? ['', 'Previous step handoff:', handoff] : []),
    '',
    resultBlock(kind),
  ].join('\n')
}

const FENCED_JSON = /```json[ \t]*\r?\n([\s\S]*?)^[ \t]*`{3,}[ \t]*\r?$/gm

const invalid = (kind: StepKind, detail: string) => ({
  valid: false,
  result: {
    status: 'failed',
    reason: 'invalid-result',
    summary: `the final message carries no ${kind.name} result`,
    detail,
  } satisfies StepResult,
})

/**
 * The step's result, from the agent's final message: its last fenced `json` block, validated
 * against the kind's declared statuses and outputs. Missing or invalid: `failed`, `invalid-result`.
 */
export function checkAgentResult(finalMessage: string, kind: StepKind) {
  const block = [...finalMessage.matchAll(FENCED_JSON)].pop()?.[1]
  if (block === undefined) return invalid(kind, 'no fenced json block in the final message')
  let value: unknown
  try {
    value = JSON.parse(block)
  } catch (error) {
    return invalid(kind, `the last fenced json block is not JSON: ${(error as Error).message}`)
  }
  const checked = checkResult(kind, value, 'agent')
  const { handoff } = checked.result
  if (handoff === undefined) return checked
  // agent markdown: inert backticks, or the next step rejects the handoff as unsafe
  return { ...checked, result: { ...checked.result, handoff: handoff.replaceAll('`', "'") } }
}

export function readResult(finalMessage: string, kind: StepKind): StepResult {
  return checkAgentResult(finalMessage, kind).result
}
