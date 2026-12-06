/**
 * Runs the colocated skill evals with a real model (#792, ADR-041, guideline `skill-evaluation`).
 * Never part of `quality-gate`: on demand (`pnpm evals`) and in the nightly/release CI job.
 *
 *   pnpm evals [--skill <name>...] [--threshold 0.8] [--judge-model sonnet]
 *              [--max-cost-usd 5] [--runs <n>] [--out <dir>] [--validate-only]
 *              [--changed [--base origin/main]]
 *
 * Exit: 0 pass-rate meets the threshold; 1 below it or invalid suites; 2 budget hit.
 */
import { fileSystemService, type FileSystemService } from '@pair/content-ops'
import { execFileSync, spawnSync } from 'child_process'
import { tmpdir } from 'os'
import { basename, dirname, join, relative, resolve } from 'path'
import { parse } from 'yaml'
import {
  collectEvalFiles,
  evalsForChangedSkills,
  parseSuite,
  put,
  summarize,
  writeSuite,
} from '../evals/skill-evals'

const REPO_ROOT = resolve(__dirname, '../../../..')
const SKILLS_PATH = 'packages/knowledge-hub/dataset/.skills'
const SKILLS_ROOT = join(REPO_ROOT, SKILLS_PATH)

function flag(args: string[], name: string, fallback: string): string {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? (args[i + 1] as string) : fallback
}

async function copySkill(fs: FileSystemService, src: string, dest: string): Promise<void> {
  for (const e of await fs.readdir(src)) {
    const from = join(src, e.name)
    if (e.isDirectory()) await copySkill(fs, from, join(dest, e.name))
    else if (!/\.eval\.ya?ml$/.test(e.name)) {
      await put(fs, join(dest, e.name), await fs.readFile(from))
    }
  }
}

function changedSkillFiles(base: string): string[] {
  const paths = execFileSync(
    'git',
    [
      'diff',
      '--name-only',
      '--no-renames',
      '-z',
      '--end-of-options',
      base + '...HEAD',
      '--',
      SKILLS_PATH,
    ],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  )
  return paths
    .split('\0')
    .filter(Boolean)
    .map(file => join(REPO_ROOT, file))
}

/** Validate and lay out the selected suites under `out`. */
async function layOut(args: string[], out: string, files: readonly string[]): Promise<number> {
  const fs = fileSystemService
  const only = args.filter((_, i) => args[i - 1] === '--skill')
  await put(
    fs,
    join(out, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'pair-skill-evals', version: '0.0.0', description: 'Pair skill evals' }),
  )
  let cases = 0
  for (const file of files) {
    const suite = parseSuite(await fs.readFile(file), relative(SKILLS_ROOT, file))
    if (only.length && !only.includes(suite.skill)) continue
    if (args.includes('--changed')) console.log('Selected suite: ' + suite.skill)
    const folder = dirname(file)
    const head = /^---\n([\s\S]*?)\n---/.exec(await fs.readFile(join(folder, 'SKILL.md')))
    const skillName = String((parse(head?.[1] ?? '') as { name?: string }).name ?? suite.skill)
    await copySkill(fs, folder, join(out, 'skills', basename(folder)))
    cases += (await writeSuite(fs, suite, skillName, out)).length
  }
  return cases
}

async function main(args: string[]): Promise<number> {
  const out = flag(args, '--out', join(tmpdir(), `pair-skill-evals-${process.pid}`))
  const { placed, misplaced } = await collectEvalFiles(fileSystemService, SKILLS_ROOT)
  if (misplaced.length) {
    const list = misplaced.map(f => `  ${relative(SKILLS_ROOT, f)}`).join('\n')
    console.error(`Evals outside a skill folder (ADR-041):\n${list}`)
    return 1
  }
  const changedOnly = args.includes('--changed')
  const files = changedOnly
    ? evalsForChangedSkills(placed, changedSkillFiles(flag(args, '--base', 'origin/main')))
    : placed
  const cases = await layOut(args, out, files)
  if (changedOnly && !cases) {
    console.log('No eval suites for changed skills')
    return 0
  }
  if (!cases && args.includes('--skill')) {
    console.error('No eval suites match the requested --skill filter')
    return 1
  }
  console.log(`${cases} eval cases laid out in ${out}`)
  if (args.includes('--validate-only')) return 0
  if (!cases) return 1
  return runEvaluations(args, out)
}

async function runEvaluations(args: string[], out: string): Promise<number> {
  const threshold = Number(flag(args, '--threshold', '0.8'))
  const json = join(out, 'result.json')
  const cli = [
    'plugin',
    'eval',
    out,
    '--trust-plugin',
    '--no-publish',
    '--threshold',
    String(threshold),
    '--judge-model',
    flag(args, '--judge-model', 'sonnet'),
    '--max-cost-usd',
    flag(args, '--max-cost-usd', '5'),
    '--json',
    json,
    ...(args.includes('--runs') ? ['--runs', flag(args, '--runs', '3')] : []),
  ]
  const run = spawnSync('claude', cli, { stdio: 'inherit' })
  if (run.error) throw run.error
  if (run.status === 2) return 2
  const s = summarize(JSON.parse(await fileSystemService.readFile(json)))
  const rate = `${(s.passRate * 100).toFixed(0)}% (${s.passed}/${s.cases})`
  const delta = `${s.meanDelta >= 0 ? '+' : ''}${s.meanDelta.toFixed(2)}`
  console.log(
    `pass rate ${rate} · cost $${s.costUsd.toFixed(2)} · ${s.durationSec.toFixed(0)}s · vs no-skill baseline ${delta}`,
  )
  return s.passRate >= threshold && run.status === 0 ? 0 : 1
}

main(process.argv.slice(2)).then(
  code => process.exit(code),
  e => {
    console.error(e)
    process.exit(1)
  },
)
