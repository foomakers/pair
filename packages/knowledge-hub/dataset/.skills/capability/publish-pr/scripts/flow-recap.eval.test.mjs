import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, test } from 'vitest'

const script = fileURLToPath(new URL('./flow-recap.mjs', import.meta.url))
const cwd = mkdtempSync(join(tmpdir(), 'pair-flow-'))
const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const plan = {
  source: 'https://github.com/acme/demo/blob',
  recap: {
    summary: 'Pause discovery when no interactive session is available.',
    diagram: 'flowchart TD\n  A["Discovery"] -->|Headless| B["Pause"]',
    branches: [{ side: 'head', path: 'flow.js', start: 1, end: 1 }],
  },
}
let base
let head

beforeAll(() => {
  git('init', '-q')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  writeFileSync(join(cwd, 'flow.js'), 'startDiscovery()\n')
  writeFileSync(join(cwd, 'README.md'), 'Original prose.\n')
  git('add', '.')
  git('commit', '-qm', 'base')
  base = git('rev-parse', 'HEAD')
  writeFileSync(join(cwd, 'flow.js'), 'if (headless) pauseDiscovery()\n')
  git('commit', '-qam', 'pause')
  head = git('rev-parse', 'HEAD')
})

afterAll(() => rmSync(cwd, { force: true, recursive: true }))

function verify(input, revisions = { base, head }) {
  const run = spawnSync(process.execPath, [script], {
    cwd,
    input: JSON.stringify({ ...input, ...revisions }),
    encoding: 'utf8',
  })
  expect(run.status, run.stderr).toBe(0)
  return JSON.parse(run.stdout)
}

test('AC 1 verifies one diagram and pins every branch to its changed source', () => {
  expect(verify(plan)).toMatchObject({
    status: 'verified',
    base,
    head,
    links: [`https://github.com/acme/demo/blob/${head}/flow.js#L1`],
  })
})

test('AC 3 returns unchanged when a prose-only comparison changes no flow', () => {
  writeFileSync(join(cwd, 'README.md'), 'Updated prose.\n')
  git('commit', '-qam', 'prose')
  const proseHead = git('rev-parse', 'HEAD')
  expect(verify({ recap: null }, { base: head, head: proseHead })).toMatchObject({
    status: 'unchanged',
    base: head,
    head: proseHead,
  })
})

test.each([
  ['invalid Mermaid', { diagram: 'flowchart TD\n  A -->' }, /Mermaid/],
  [
    'unsupported branch',
    { branches: [{ side: 'head', path: 'README.md', start: 1, end: 1 }] },
    /changed source/,
  ],
])('AC 4 rejects %s and names the comparison', (_case, patch, reason) => {
  expect(verify({ ...plan, recap: { ...plan.recap, ...patch } })).toMatchObject({
    status: 'invalid',
    reason: expect.stringMatching(reason),
    base,
    head,
  })
})
