import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileSystemService as fs } from '@pair/content-ops/file-system'
import { parse } from 'yaml'

// #804 AC-1/AC-2: workflow preparation lets the evaluator start on a fresh checkout.
const root = resolve(import.meta.dirname, '../../..')
const revision = process.argv[2] ?? 'HEAD'
const scratch = fs.mkdtempSync(join(tmpdir(), 'pair-skill-evals-'))
const checkout = join(scratch, 'checkout')
const git = args => execFileSync('git', args, { cwd: root })

try {
  git(['worktree', 'add', '--quiet', '--detach', '--', checkout, revision])
  try {
    assert.ok(
      !fs.existsSync(join(checkout, 'packages/content-ops/dist')),
      'expected a clean checkout',
    )
    const workflow = parse(fs.readFileSync(join(checkout, '.github/workflows/skill-evals.yml')))
    const { steps } = workflow.jobs.evals
    const evaluator = steps.findIndex(step =>
      ['Run evals', 'Validate eval suites'].includes(step.name),
    )
    assert.ok(evaluator >= 0, 'Skill evals job must invoke the evaluator')

    const preparation = steps
      .slice(0, evaluator)
      .filter(step => !step.if && step.run?.startsWith('pnpm '))
    assert.ok(
      preparation.some(step => step.run === 'pnpm install --frozen-lockfile'),
      'expected the frozen install',
    )
    const options = {
      cwd: checkout,
      encoding: 'utf8',
      env: { ...process.env, HUSKY: '0', ANTHROPIC_API_KEY: '', CLAUDE_CODE_OAUTH_TOKEN: '' },
    }
    for (const { run } of preparation) {
      execFileSync('bash', ['-eo', 'pipefail', '-c', run], options)
    }
    const output = execFileSync(
      'pnpm',
      ['evals', '--validate-only', '--out', join(scratch, 'cases')],
      options,
    )
    assert.match(output, /^\s*[1-9]\d* eval cases laid out in /m)
    if (steps[evaluator].name === 'Validate eval suites') {
      const run = steps[evaluator].run
      const evalCalls = run.split('\n').filter(line => line.includes('pnpm evals'))
      assert.ok(evalCalls.length > 0 && evalCalls.every(line => line.includes('--validate-only')))
      const validation = execFileSync('bash', ['-eo', 'pipefail', '-c', run], {
        ...options,
        env: { ...options.env, EVAL_SKILL: 'classify' },
      })
      assert.match(validation, /^\s*[1-9]\d* eval cases laid out in /m)

      // #804 AC-3: a mistyped manual filter must fail validation.
      const unknownSkill = spawnSync('bash', ['-eo', 'pipefail', '-c', run], {
        ...options,
        env: { ...options.env, EVAL_SKILL: 'clasify' },
      })
      assert.equal(unknownSkill.status, 1, unknownSkill.stdout + unknownSkill.stderr)
      assert.match(unknownSkill.stderr, /No eval suites match/)

      // #804 AC-4: moving a file to a skill without a suite still affects its source suite.
      const skills = 'packages/knowledge-hub/dataset/.skills/process'
      execFileSync(
        'git',
        ['mv', '--', `${skills}/review/scripts/word-limits.mjs`, `${skills}/fix/word-limits.mjs`],
        options,
      )
      execFileSync(
        'git',
        [
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'user.name=Pair Regression',
          '-c',
          'user.email=pair-regression@example.invalid',
          'commit',
          '--quiet',
          '-m',
          'Move review helper to fix skill',
        ],
        options,
      )
      const changed = execFileSync(
        'pnpm',
        [
          'evals',
          '--validate-only',
          '--changed',
          '--base',
          'HEAD^',
          '--out',
          join(scratch, 'changed'),
        ],
        options,
      )
      assert.match(changed, /^Selected suite: review$/m)
    }
  } finally {
    git(['worktree', 'remove', '--force', checkout])
  }
} finally {
  fs.rmSync(scratch, { recursive: true, force: true })
}
