/**
 * Skill eval harness (#792, ADR-041). Skill evals are colocated `<skill>/<skill>.eval.yaml` files;
 * this module validates them and lays them out as a `claude plugin eval` suite
 * (`evals/<case>/prompt.md` + `graders/*.md`). It never runs a model itself.
 */
import { parse } from 'yaml'
import { basename, dirname, join, sep } from 'path'
import type { FileSystemService } from '@pair/content-ops'

export type Grader =
  | { type: 'regex'; pattern: string; flags: string }
  | { type: 'file_exists'; path: string }
  | { type: 'tool_used'; tool: string; inputMatch: string; min: number; max: number }
  | { type: 'llm'; criteria: string }

export type EvalCase = {
  id: string
  kind: 'trigger' | 'non-trigger' | 'behavior'
  prompt: string
  runs: number
  graders: Grader[]
}

export type EvalSuite = { skill: string; cases: EvalCase[] }

/** Write a file, creating parent directories. */
export async function put(fs: FileSystemService, file: string, content: string): Promise<void> {
  await fs.mkdir(dirname(file), { recursive: true })
  await fs.writeFile(file, content)
}

const MIN_RUNS = 3
const kinds = ['trigger', 'non-trigger', 'behavior']
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** `*.eval.yaml` files under a skills root; `misplaced` = outside a skill folder (ADR-041). */
export async function collectEvalFiles(
  fs: FileSystemService,
  skillsRoot: string,
): Promise<{ placed: string[]; misplaced: string[] }> {
  const placed: string[] = []
  const misplaced: string[] = []
  async function walk(dir: string, depth: number): Promise<void> {
    for (const e of await fs.readdir(dir)) {
      const full = join(dir, e.name)
      if (e.isDirectory()) await walk(full, depth + 1)
      else if (/\.eval\.ya?ml$/.test(e.name)) {
        // skill folder = <root>/next or <root>/<group>/<name>
        const inSkill = depth >= 2 || (depth === 1 && basename(dir) === 'next')
        ;(inSkill ? placed : misplaced).push(full)
      }
    }
  }
  await walk(skillsRoot, 0)
  return { placed: placed.sort(), misplaced: misplaced.sort() }
}

export function evalsForChangedSkills(
  evalFiles: readonly string[],
  changedFiles: readonly string[],
): string[] {
  return evalFiles.filter(file => {
    const skillFolder = dirname(file) + sep
    return changedFiles.some(changed => changed.startsWith(skillFolder))
  })
}

function parseGrader(raw: unknown, where: string): Grader {
  if (!isRecord(raw)) throw new Error(`${where}: grader must be a mapping`)
  const str = (k: string): string => {
    const v = raw[k]
    if (typeof v !== 'string' || !v) throw new Error(`${where}: grader.${k} must be a string`)
    return v
  }
  switch (raw['type']) {
    case 'regex':
      return { type: 'regex', pattern: str('pattern'), flags: String(raw['flags'] ?? 'i') }
    case 'file_exists':
      return { type: 'file_exists', path: str('path') }
    case 'tool_used':
      return {
        type: 'tool_used',
        tool: str('tool'),
        inputMatch: String(raw['input_match'] ?? ''),
        min: Number(raw['min'] ?? 1),
        max: Number(raw['max'] ?? 999),
      }
    case 'llm':
      return { type: 'llm', criteria: str('criteria') }
    default:
      throw new Error(`${where}: unknown grader type ${String(raw['type'])}`)
  }
}

function checkGraders(graders: Grader[], where: string): void {
  const firstLlm = graders.findIndex(g => g.type === 'llm')
  if (firstLlm >= 0 && graders.slice(firstLlm).some(g => g.type !== 'llm')) {
    throw new Error(`${where}: deterministic graders must precede llm graders`)
  }
  if (!graders.some(g => g.type !== 'tool_used')) {
    throw new Error(`${where}: needs at least one outcome grader (not only tool_used)`)
  }
}

function parseCase(c: unknown, where: string): EvalCase {
  if (!isRecord(c) || typeof c['id'] !== 'string' || typeof c['prompt'] !== 'string') {
    throw new Error(`${where}: id and prompt are required`)
  }
  const kind = String(c['kind'])
  if (!kinds.includes(kind)) throw new Error(`${where}: kind must be ${kinds.join(' | ')}`)
  const runs = Number(c['runs'] ?? MIN_RUNS)
  if (runs < MIN_RUNS) throw new Error(`${where}: runs must be >= ${MIN_RUNS} (non-determinism)`)
  const raw: unknown[] = Array.isArray(c['graders']) ? c['graders'] : []
  const graders = raw.map(g => parseGrader(g, where))
  checkGraders(graders, where)
  return { id: c['id'], kind: kind as EvalCase['kind'], prompt: c['prompt'], runs, graders }
}

/** Parse and validate one suite. Throws with the offending location on the first violation. */
export function parseSuite(source: string, file: string): EvalSuite {
  const doc: unknown = parse(source)
  if (!isRecord(doc) || typeof doc['skill'] !== 'string' || !Array.isArray(doc['cases'])) {
    throw new Error(`${file}: expected { skill, cases[] }`)
  }
  const cases = doc['cases'].map((c: unknown, i) => parseCase(c, `${file} case #${i + 1}`))
  for (const k of ['trigger', 'non-trigger'] as const) {
    if (!cases.some(c => c.kind === k)) throw new Error(`${file}: needs at least one ${k} case`)
  }
  return { skill: doc['skill'], cases }
}

function graderFile(g: Grader): string {
  switch (g.type) {
    case 'regex':
      return `---\ntype: regex\npattern: ${JSON.stringify(g.pattern)}\nflags: ${JSON.stringify(g.flags)}\nweight: 1\n---\n`
    case 'file_exists':
      return `---\ntype: file_exists\npath: ${JSON.stringify(g.path)}\nweight: 1\n---\n`
    case 'tool_used':
      return `---\ntype: tool_used\ntool: ${g.tool}\n${g.inputMatch ? `input_match: ${JSON.stringify(g.inputMatch)}\n` : ''}min: ${g.min}\nmax: ${g.max}\nweight: 1\n---\n`
    case 'llm':
      return `---\ntype: llm\nweight: 1\n---\n\n${g.criteria}\n`
  }
}

/** Skill-fired indicator for trigger cases, "must not fire" for non-trigger ones (display-only under ablation). */
function routingGrader(c: EvalCase, skillName: string): Grader | undefined {
  if (c.kind === 'trigger') {
    return { type: 'tool_used', tool: 'Skill', inputMatch: skillName, min: 1, max: 999 }
  }
  if (c.kind === 'non-trigger') {
    return { type: 'tool_used', tool: 'Skill', inputMatch: skillName, min: 0, max: 0 }
  }
  return undefined
}

/**
 * Lay one suite out as plugin-eval cases under `<outDir>/evals`. `skillName` is the skill's
 * frontmatter name (what the model sees). Returns the case directory names written.
 */
export async function writeSuite(
  fs: FileSystemService,
  suite: EvalSuite,
  skillName: string,
  outDir: string,
): Promise<string[]> {
  const written: string[] = []
  for (const c of suite.cases) {
    const slug = `${suite.skill}--${c.id}`
    const dir = join(outDir, 'evals', slug)
    const routing = routingGrader(c, skillName)
    const graders = routing ? [...c.graders, routing] : c.graders
    const frontmatter = `---\nname: ${slug}\ntags: [${suite.skill}, ${c.kind}]\nruns: ${c.runs}\nmax_turns: 10\nallowed_tools: [Read, Glob, Grep, Skill]\n---\n\n`
    await put(fs, join(dir, 'prompt.md'), `${frontmatter}${c.prompt.trim()}\n`)
    for (const [i, g] of graders.entries()) {
      await put(
        fs,
        join(dir, 'graders', `${String(i + 1).padStart(2, '0')}-${g.type}.md`),
        graderFile(g),
      )
    }
    written.push(slug)
  }
  return written
}

export type RunSummary = {
  cases: number
  passed: number
  passRate: number
  costUsd: number
  durationSec: number
  /** Mean score gain of with-skill over the no-skill baseline arm. */
  meanDelta: number
}

/** Reduce `claude plugin eval --json` output (schemaVersion 1) to pass rate / cost / duration / baseline delta. */
export function summarize(result: unknown): RunSummary {
  const r = isRecord(result) ? result : {}
  const agg = isRecord(r['aggregates']) ? r['aggregates'] : {}
  const cases = Number(agg['casesTotal'] ?? 0)
  const passed = Number(agg['casesPassed'] ?? 0)
  return {
    cases,
    passed,
    passRate: cases ? passed / cases : 0,
    costUsd: Number(r['costUsd'] ?? 0),
    durationSec: Number(r['durationSeconds'] ?? 0),
    meanDelta: Number(agg['meanDelta'] ?? 0),
  }
}
