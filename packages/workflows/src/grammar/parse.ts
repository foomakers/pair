import { isAlias, isMap, isNode, isScalar, isSeq, LineCounter, parseDocument, visit } from 'yaml'
import { violations, type Path } from '../schema'
import {
  ancestorsOf,
  errorAt,
  expandedStepSchema,
  expandedWorkflowSchema,
  firstWordBeyond,
  MAX_PROMPT_WORDS,
  nameError,
  stepSchema,
  workflowSchemaV1,
  type Lines,
  type ParsedWorkflow,
  type Step,
  type Workflow,
  type WorkflowError,
} from '.'

/** The Pair YAML parser: the edge that turns source text into a plan. Scheduling, next and record never import it. */

function collectLines(node: unknown, path: Path, counter: LineCounter): Record<string, number> {
  const at = (child: unknown): number =>
    isNode(child) && child.range ? counter.linePos(child.range[0]).line : 1
  if (isMap(node))
    return Object.assign(
      {},
      ...node.items.map(pair => {
        const here = [...path, String(isScalar(pair.key) ? pair.key.value : pair.key)]
        return { [JSON.stringify(here)]: at(pair.key), ...collectLines(pair.value, here, counter) }
      }),
    ) as Record<string, number>
  if (isSeq(node))
    return Object.assign(
      {},
      ...node.items.map((item, index) => ({
        [JSON.stringify([...path, index])]: at(item),
        ...collectLines(item, [...path, index], counter),
      })),
    ) as Record<string, number>
  return {}
}

const SYNTAX_FIX: Readonly<Record<string, string>> = {
  DUPLICATE_KEY: 'remove or rename the second key',
  MULTIPLE_DOCS: 'keep one document per file',
}

/** YAML 1.2 only, declarative only: a syntax error, a duplicate key, an anchor, an alias or a tag refuses the file. */
function syntaxErrors(
  doc: ReturnType<typeof parseDocument>,
  file: string,
  counter: LineCounter,
): WorkflowError[] {
  const errors: WorkflowError[] = doc.errors.map(error => ({
    file,
    line: error.linePos?.[0].line ?? 1,
    key: '',
    problem: (error.message.split('\n')[0] ?? '').replace(/ at line \d+, column \d+:?$/, ''),
    fix: SYNTAX_FIX[error.code] ?? 'correct the YAML syntax',
  }))
  const refuse = (offset: number, problem: string) =>
    errors.push({
      file,
      line: counter.linePos(offset).line,
      key: '',
      problem,
      fix: 'write the value in full, as plain YAML',
    })
  visit(doc, {
    Node(_key, node) {
      const start = node.range?.[0] ?? 0
      if (isAlias(node))
        refuse(start, `unsupported construct: alias *${node.source} is not allowed`)
      else if (node.anchor !== undefined)
        refuse(start, `unsupported construct: anchor &${node.anchor} is not allowed`)
      else if (node.tag !== undefined)
        refuse(start, `unsupported construct: tag ${node.tag} is not allowed`)
    },
  })
  return errors
}

type RawStep = Omit<Step, 'id' | 'steps'> & { steps?: Record<string, RawStep> }

const parseStep = ([id, raw]: [string, RawStep]): Step => {
  const { steps, ...rest } = raw
  return {
    ...rest,
    id,
    ...(steps !== undefined && { steps: Object.entries(steps).map(parseStep) }),
  }
}

/** A YAML source read under the package's strict rules: its value and the line of every key, or the syntax errors. */
export type StrictSource =
  | { readonly value: unknown; readonly lines: Lines; readonly errors: readonly [] }
  | {
      readonly value?: undefined
      readonly lines?: undefined
      readonly errors: readonly WorkflowError[]
    }

/** YAML 1.2, no anchors, tags or duplicate keys: the one reading every file of the package shares. */
export function parseStrict(text: string, file: string): StrictSource {
  const counter = new LineCounter()
  const doc = parseDocument(text, { version: '1.2', lineCounter: counter, merge: false })
  const syntax = syntaxErrors(doc, file, counter)
  if (syntax.length > 0) return { errors: syntax }
  return { value: doc.toJS(), lines: collectLines(doc.contents, [], counter), errors: [] }
}

function promptLengthErrors(
  source: Pick<Workflow, 'file' | 'lines'>,
  path: Path,
  prompt: string | undefined,
): WorkflowError[] {
  if (prompt === undefined || firstWordBeyond(prompt, MAX_PROMPT_WORDS) === undefined) return []
  return [
    errorAt(source, [...path, 'prompt'], {
      problem: `prompt exceeds ${MAX_PROMPT_WORDS} words`,
      fix: `shorten it to at most ${MAX_PROMPT_WORDS} words`,
    }),
  ]
}

/** The first two top-level steps neither of which waits for the other: they run concurrently (#705). */
function unorderedPair(steps: readonly Step[]): readonly [string, string] | undefined {
  for (const [i, a] of steps.entries())
    for (const b of steps.slice(i + 1))
      if (!ancestorsOf(a, steps).has(b.id) && !ancestorsOf(b, steps).has(a.id)) return [a.id, b.id]
  return undefined
}

function watchConcurrencyErrors(
  mode: string | undefined,
  steps: readonly Step[],
  source: Pick<Workflow, 'file' | 'lines'>,
): WorkflowError[] {
  const pair = mode === 'watch' ? unorderedPair(steps) : undefined
  if (pair === undefined) return []
  return [
    errorAt(source, ['supervisor', 'mode'], {
      problem: `mode watch supports one step at a time, but '${pair[0]}' and '${pair[1]}' can run together`,
      fix: 'chain them with needs, or use mode on-demand',
    }),
  ]
}

/** Parses one workflow file: a typed `Workflow`, or every error found, each with file, line, key and fix. */
export function parseWorkflow(text: string, file: string, expanded = false): ParsedWorkflow {
  const source = parseStrict(text, file)
  if (source.lines === undefined) return { errors: source.errors }
  const { lines } = source
  const value = source.value as Omit<Workflow, 'steps' | 'file' | 'lines'> & {
    steps: Record<string, RawStep>
  }
  const errors = [
    ...violations(expanded ? expandedWorkflowSchema : workflowSchemaV1, value).map(found =>
      errorAt({ file, lines }, found.path, found),
    ),
    ...nameError(value, file, lines),
    ...Object.entries(value?.steps ?? {}).flatMap(([id, step]) =>
      Object.entries(step?.steps ?? {}).flatMap(([childId, child]) =>
        violations(expanded ? expandedStepSchema : stepSchema, child).map(found =>
          errorAt({ file, lines }, ['steps', id, 'steps', childId, ...found.path], found),
        ),
      ),
    ),
  ]
  if (errors.length > 0) return { errors }
  const stepsWithPaths = Object.entries(value.steps).flatMap(([id, step]) => [
    [['steps', id], step] as const,
    ...Object.entries(step.steps ?? {}).map(
      ([childId, child]) => [['steps', id, 'steps', childId], child] as const,
    ),
  ])
  const undeclared = stepsWithPaths
    .filter(
      ([, step]) => step.alias !== undefined && !Object.hasOwn(value.aliases ?? {}, step.alias),
    )
    .map(([path, step]) =>
      errorAt({ file, lines }, [...path, 'alias'], {
        problem: `alias '${String(step.alias)}' is not declared in aliases`,
        fix: `declare ${String(step.alias)} under aliases, or cite a declared alias`,
      }),
    )
  const longPrompts = stepsWithPaths.flatMap(([path, step]) =>
    promptLengthErrors({ file, lines }, path, step.prompt),
  )
  const steps = Object.entries(value.steps).map(parseStep)
  const watch = watchConcurrencyErrors(value.supervisor?.mode, steps, { file, lines })
  const late = [...undeclared, ...longPrompts, ...watch]
  if (late.length > 0) return { errors: late }

  return { workflow: { ...value, steps, file, lines }, errors: [] }
}
