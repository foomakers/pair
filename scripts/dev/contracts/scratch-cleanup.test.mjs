// US-995 AC1/AC2: repeat validation leaves no owned scratch and review closes its scratch.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

for (const suite of [
  'scripts/dev/rtk-review-hook.test.mjs',
  'scripts/dev/rtk-session-path.test.mjs',
  'scripts/dev/contracts/hook-git-env.test.mjs',
]) {
  test(`US-995: ${suite} leaves unrelated temporary files untouched and removes own scratch`, t => {
    const root = mkdtempSync(join(tmpdir(), 'cleanup-contract-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    writeFileSync(join(root, 'unrelated'), 'keep')
    const env = { ...process.env, TMPDIR: root, TMP: root, TEMP: root }
    delete env.NODE_TEST_CONTEXT
    const result = spawnSync(process.execPath, ['--test', join(repo, suite)], {
      cwd: repo,
      env,
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.deepEqual(readdirSync(root), ['unrelated'])
    assert.equal(readFileSync(join(root, 'unrelated'), 'utf8'), 'keep')
  })
}

test('US-995: review cleanup is an explicit guarded exit invariant', () => {
  for (const file of [
    'packages/knowledge-hub/dataset/.skills/process/review/SKILL.md',
    '.claude/skills/pair-process-review/SKILL.md',
  ]) {
    const text = readFileSync(join(repo, file), 'utf8')
    assert.match(text, /Scratch cleanup \(all exits\)/)
    assert.match(text, /git worktree remove.*without `--force`/)
    assert.match(text, /preserve.*dirty/i)
  }
})
