#!/usr/bin/env node
// analyze.mjs — the numbers of pair-capability-analyze-workflow-runs (#697). Same files, same numbers.
// Usage: node analyze.mjs <cost|time|passes|compare|trend> [--working <dir>] [--runs <dir>] [--run <id>] [--card <id>]
//          [--workflow <name>] [--prices <file.json>] [--by card|workflow]
// Reads retained and legacy workflow instances via the bundled workflow runtime. JSON on stdout.
// Exit: 0 answered · 2 usage or unreadable input (the cause on stderr, no numbers).
// Rules: every number carries its `source` (measured | estimated | unknown); a sum with an estimated
// entry is an estimate; unknown entries are listed, never counted as zero; values of different
// sources are never compared; cost is never invented — no price row, "not calculated".
// Prices: `{ "<model>": { "read": n, "cached": n, "written": n } }`, per million tokens, kept by hand.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const QUESTIONS = ['cost', 'time', 'passes', 'compare', 'trend', 'convergence', 'decisions']
const TOKENS = ['read', 'cached', 'written']
const NOT_CALCULATED = 'not calculated'
const unknown = { value: null, source: 'unknown' }
const isReconstructed = row => row.reconstructed === true || typeof row.reconstructed === 'string' && row.reconstructed.trim() !== ''

function token(raw) {
  return (raw?.source === 'measured' || raw?.source === 'estimated') &&
    Number.isFinite(raw.value) && raw.value >= 0 ? raw : unknown
}

function stepOf(row) {
  return {
    ...row,
    status: row.status === 'needs-human' ? 'needs-decision' : row.status,
    ...(isReconstructed(row) && { reconstructed: true }),
    tokens: Object.fromEntries(TOKENS.map(name => [name, token(row.tokens?.[name])])),
  }
}

function readHistory(options) {
  const here = dirname(fileURLToPath(import.meta.url))
  const runtime = ['workflow', 'pair-capability-workflow']
    .map(skill => resolve(here, '..', '..', skill, 'scripts', 'workflow.mjs'))
    .find(existsSync)
  if (runtime === undefined) throw new Error('the installed workflow runtime is missing')
  const args = ['telemetry', 'read']
  for (const key of ['working', 'runs', 'run']) {
    if (options[key] !== undefined) args.push(`--${key}`, options[key])
  }
  return JSON.parse(execFileSync(process.execPath, [runtime, ...args], {
    encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, timeout: 60_000,
  }))
}

function summarize({ instance, rows }) {
  const steps = rows.filter(row => row.type === 'step').map(stepOf)
  const { run, workflow, card, telemetryDirectory } = steps[0] ?? rows[0]
  const last = rows.findLast(row => row.type !== 'supervisor')
  const status = last?.type === 'run' && !last.historical ? last.status : 'open'
  let segment = []
  const parks = []
  const closings = []
  for (const row of rows) {
    if (row.type === 'step') segment.push(stepOf(row))
    if (row.type !== 'run') continue
    closings.push(row.status)
    if (row.status === 'parked') {
      const cause = segment.findLast(step => ['blocked', 'needs-decision', 'exhausted'].includes(step.status) && step.escalate?.do !== 'continue')
      if (cause) parks.push({ step: cause.step, reason: cause.reason })
    }
    segment = []
  }
  return { run, instance, workflow, card, telemetryDirectory, status, steps, parks, closings, reconstructed: rows.some(isReconstructed) }
}

function selected(instances, only) {
  return instances.map(summarize)
    .filter(one => ['run', 'card', 'workflow'].every(key => only[key] === undefined || one[key] === only[key]))
}

/** Read an explicit legacy run tree without modifying it. */
export function readRuns(dir, only = {}) {
  const result = readHistory({ runs: dir, run: only.run })
  if (result.issues.length) throw new Error(result.issues.join('\n'))
  return selected(result.instances, only)
}

const clocked = (value, reconstructed) => ({ value, source: reconstructed ? 'estimated' : 'measured' })
const at = step => `${step.step}#${step.attempt}`
const total = values => values.reduce((sum, value) => sum + value, 0)

/** The sum of one token entry over step records. */
function sumOf(name, steps) {
  const known = steps.map(step => step.tokens[name]).filter(entry => entry.value !== null)
  const unknown = steps.filter(step => step.tokens[name].value === null).map(at)
  const listed = unknown.length > 0 ? { unknown } : {}
  if (known.length === 0) return { value: null, source: 'unknown', ...listed }
  const source = known.every(entry => entry.source === 'measured') ? 'measured' : 'estimated'
  return { value: total(known.map(entry => entry.value)), source, ...listed }
}

const tokensOf = steps => Object.fromEntries(TOKENS.map(name => [name, sumOf(name, steps)]))
const durationOf = steps => clocked(total(steps.map(step => step.durationMs)), steps.some(step => step.reconstructed))

/** Price units (tokens × price per million) of a step: undefined without a price row, with a row missing the price of a known entry, or without any known entry. */
function unitsOf(step, prices) {
  const row = prices?.[step.model]
  const known = TOKENS.filter(name => step.tokens[name].value !== null)
  if (row === undefined || known.length === 0) return undefined
  if (known.some(name => typeof row[name] !== 'number')) return undefined
  return {
    units: total(known.map(name => step.tokens[name].value * row[name])),
    measured: TOKENS.every(name => step.tokens[name].source === 'measured'),
  }
}

/** A cost with its origin, or "not calculated" as soon as one step has no price. */
function costOf(steps, prices) {
  if (steps.length === 0) return NOT_CALCULATED
  const priced = steps.map(step => unitsOf(step, prices))
  if (priced.some(one => one === undefined)) return NOT_CALCULATED
  // A token entry that is unknown is left out of the cost, never counted as zero: the cost says which steps.
  const unknown = steps.filter(step => TOKENS.some(name => step.tokens[name].value === null)).map(at)
  return {
    value: Number((total(priced.map(one => one.units)) / 1e6).toFixed(6)),
    source: priced.every(one => one.measured) ? 'measured' : 'estimated',
    ...(unknown.length > 0 && { unknown }),
  }
}

const identityOf = ({ run, instance, workflow, card, telemetryDirectory, status, reconstructed, closings }) => ({ run, instance, workflow, card, telemetryDirectory, status, reconstructed, closings })

const cost = (runs, { prices }) => ({
  runs: runs.map(one => ({
    ...identityOf(one),
    steps: one.steps.map(step => ({
      step: step.step,
      attempt: step.attempt,
      kind: step.kind,
      engine: step.engine,
      ...(step.model !== undefined && { model: step.model }),
      tokens: step.tokens,
      ...(step.reconstructed && { reconstructed: true }),
      ...(step.estimate !== undefined && { estimate: step.estimate }),
      cost: costOf([step], prices),
    })),
    total: { tokens: tokensOf(one.steps), cost: costOf(one.steps, prices) },
  })),
})

/** `steps` grouped by `key`, in key order. */
function groupBy(steps, key) {
  const groups = new Map()
  for (const step of steps) groups.set(step[key], [...(groups.get(step[key]) ?? []), step])
  return [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

const time = runs => ({
  runs: runs.map(one => {
    const slowest = one.steps.reduce((slow, step) => (!slow || step.durationMs > slow.durationMs ? step : slow), undefined)
    return {
      ...identityOf(one),
      steps: one.steps.map(step => ({
        step: step.step,
        attempt: step.attempt,
        kind: step.kind,
        durationMs: clocked(step.durationMs, step.reconstructed),
      })),
      kinds: groupBy(one.steps, 'kind').map(([kind, steps]) => ({
        kind,
        executions: steps.length,
        durationMs: durationOf(steps),
      })),
      ...(slowest && { slowest: { step: slowest.step, attempt: slowest.attempt, durationMs: clocked(slowest.durationMs, slowest.reconstructed) } }),
      durationMs: durationOf(one.steps),
    }
  }),
})

const passes = runs => ({
  runs: runs.map(one => ({
    ...identityOf(one),
    steps: groupBy(one.steps, 'step').map(([step, steps]) => ({
      step,
      executions: steps.length,
      statuses: steps.map(each => each.status),
    })),
    executions: one.steps.length,
  })),
})

/** What a run launched its steps with: host, engine, model and effort — one entry per distinct combination. */
const configurationOf = steps =>
  [...new Set(steps.map(step => `${step.host} ${[step.engine, step.model, step.effort].filter(Boolean).join('/')}`))].join(' + ')

/** The lowest and the highest of one figure across runs — refused when the figures differ in origin or hold unknown entries. */
function compared(rows, pick) {
  const figures = rows.map(row => ({ run: row.run, instance: row.instance, ...pick(row) }))
  const sources = [...new Set(figures.map(one => (one.unknown === undefined ? one.source : 'unknown')))].sort()
  if (sources.length > 1 || sources[0] === 'unknown') return { refused: sources.join(' against ') }
  const ordered = [...figures].sort((a, b) => a.value - b.value)
  const [lowest, highest] = [ordered[0], ordered.at(-1)]
  return { source: sources[0], lowest: lowest.run, highest: highest.run, lowestInstance: lowest.instance, highestInstance: highest.instance, difference: highest.value - lowest.value }
}

function compare(runs, { prices, by = 'card' }) {
  const rows = runs.map(one => ({
    ...identityOf(one),
    configuration: configurationOf(one.steps),
    steps: one.steps.filter(step => step.kind !== 'loop').length,
    parks: one.parks,
    durationMs: durationOf(one.steps),
    tokens: tokensOf(one.steps),
    cost: costOf(one.steps, prices),
  }))
  const groups = groupBy(rows.filter(row => row[by] !== undefined), by)
  return {
    by,
    groups: groups
      .filter(([, members]) => members.length > 1)
      .map(([key, members]) => ({
        [by]: key,
        runs: members,
        comparison: {
          durationMs: compared(members, row => row.durationMs),
          ...Object.fromEntries(TOKENS.map(name => [name, compared(members, row => row.tokens[name])])),
        },
      })),
    // Alone in their group: nothing to compare them with. In name order, like the runs.
    single: groups.filter(([, members]) => members.length === 1).map(([, [member]]) => member.run).sort(),
  }
}

/** Median and range of sorted values. */
function stats(values) {
  const middle = values.length >> 1
  return {
    median: values.length % 2 === 1 ? values[middle] : (values[middle - 1] + values[middle]) / 2,
    min: values[0],
    max: values.at(-1),
    n: values.length,
  }
}

/** Median and range of figures, per origin when both are present; a figure with unknown entries is left out and counted. */
function spread(figures) {
  const known = figures.filter(one => one.value !== null && one.unknown === undefined)
  const values = known.map(one => one.value).sort((a, b) => a - b)
  const left = figures.length - known.length
  const unknown = left > 0 ? { unknown: left } : {}
  if (values.length === 0) return { median: null, min: null, max: null, n: 0, source: 'unknown', ...unknown }
  const [measured, estimated] = ['measured', 'estimated'].map(source => known.filter(one => one.source === source).map(one => one.value).sort((a, b) => a - b))
  // Measured and estimated values are never put in one figure: each origin has its own.
  if (measured.length > 0 && estimated.length > 0) return { measured: stats(measured), estimated: stats(estimated), ...unknown }
  return { ...stats(values), source: estimated.length > 0 ? 'estimated' : 'measured', ...unknown }
}

const spreadOf = groups => ({
  durationMs: spread(groups.map(durationOf)),
  tokens: Object.fromEntries(TOKENS.map(name => [name, spread(groups.map(steps => sumOf(name, steps)))])),
})

const trend = runs => ({
  workflows: groupBy(runs, 'workflow').map(([workflow, members]) => ({
    workflow,
    runs: members.length,
    ...spreadOf(members.map(one => one.steps)),
  })),
  kinds: groupBy(runs.flatMap(one => one.steps), 'kind').map(([kind, steps]) => ({
    kind,
    executions: steps.length,
    ...spreadOf(steps.map(step => [step])),
  })),
})

const convergence = runs => {
  const cards = runs.flatMap(({ run, instance, card, workflow, steps }) => {
    const reviews = steps.filter(step => step.kind === 'review' && step.findingCounts)
    if (!reviews.length) return []
    const rounds = reviews.map((step, index) => ({ round: step.round ?? index + 1, ...step.findingCounts }))
    let lastRound = reviews[0].round
    const pairs = reviews.slice(1).map((review, index) => {
      const previous = reviews[index]
      const reset = review.round != null && lastRound != null && review.round <= lastRound
      if (review.round != null) lastRound = review.round
      const between = steps.slice(steps.indexOf(previous) + 1, steps.indexOf(review))
      return { review, previous, reset, fixed: !reset && between.some(step => step.kind === 'fix') }
    })
    return [{
      run, instance, card, workflow, rounds,
      loopRounds: reviews.filter(step => step.round != null).length,
      growth: pairs.some(({ review, previous, reset }) => !reset && (review.findingCounts.blockingOpen ?? review.findingCounts.open) > (previous.findingCounts.blockingOpen ?? previous.findingCounts.open)),
      newAfterFix: total(pairs.filter(pair => pair.fixed).map(pair => pair.review.findingCounts.new)),
    }]
  })
  const loops = cards.filter(card => card.loopRounds > 0)
  return { cards, meanRounds: loops.length ? total(loops.map(card => card.loopRounds)) / loops.length : null }
}

/** Why each `when` step ran or was skipped: the engine's own one-line explanation, same text as the monitor. */
const decisions = runs => runs.flatMap(({ run, instance, card, workflow, steps }) =>
  steps.filter(step => step.explain).map(step => ({ run, instance, card, workflow, step: step.step, attempt: step.attempt, round: step.round ?? null, explain: step.explain })))

const ANSWERS = { cost, time, passes, compare, trend, convergence, decisions }

function notesOf(runs) {
  const sessions = runs.filter(one => one.steps.some(step => step.host === 'session')).map(one => one.run)
  if (sessions.length === 0) return []
  return [
    `session runs (${sessions.join(', ')}): \`cached\` is unknown there and the other tokens are lower-bound estimates from text — an efficiency comparison needs \`pair-cli run\``,
  ]
}

/** The answer to one question over `runs` (from `readRuns`). `options`: `prices`, and `by` for `compare`. */
export function answer(question, runs, options = {}) {
  return { question, ...ANSWERS[question](runs, options), notes: notesOf(runs) }
}

function main(argv) {
  const arg = key => {
    const index = argv.indexOf(key)
    return index >= 0 ? argv[index + 1] : undefined
  }
  const [question] = argv
  const by = arg('--by')
  if (!QUESTIONS.includes(question) || (by !== undefined && by !== 'card' && by !== 'workflow')) {
    console.error(
      `usage: analyze.mjs <${QUESTIONS.filter(one => one !== 'convergence').join('|')}> (also: convergence, decisions) [--working <dir>] [--runs <dir>] [--run <id>] [--card <id>] [--workflow <name>] [--prices <file.json>] [--by card|workflow]`,
    )
    return 2
  }
  try {
    const only = { run: arg('--run'), card: arg('--card'), workflow: arg('--workflow') }
    const result = readHistory({ working: arg('--working'), runs: arg('--runs'), run: only.run })
    if (arg('--runs') !== undefined && result.issues.length) throw new Error(result.issues.join('\n'))
    const runs = selected(result.instances, only)
    const file = arg('--prices')
    const prices = file === undefined ? undefined : JSON.parse(readFileSync(file, 'utf8'))
    const report = answer(question, runs, { prices, ...(by !== undefined && { by }) })
    if (result.issues.length) report.notes.push(...result.issues)
    console.log(JSON.stringify(report, null, 2))
    return 0
  } catch (error) {
    console.error(`analyze: ${error.message}`)
    return 2
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) process.exitCode = main(process.argv.slice(2))
