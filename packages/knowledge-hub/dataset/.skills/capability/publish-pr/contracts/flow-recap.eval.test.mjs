import { execFileSync, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fileSystemService as fs } from '@pair/content-ops/file-system'
import { afterAll, beforeAll, expect, test } from 'vitest'

const cwd = fs.mkdtempSync(join(tmpdir(), 'pair-flow-'))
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
let proseHead

beforeAll(() => {
  git('init', '-q')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  fs.writeFileSync(join(cwd, 'flow.js'), 'startDiscovery()\n')
  fs.writeFileSync(join(cwd, 'README.md'), 'Original prose.\n')
  git('add', '.')
  git('commit', '-qm', 'base')
  base = git('rev-parse', 'HEAD')
  fs.writeFileSync(join(cwd, 'flow.js'), 'if (headless) pauseDiscovery()\n')
  git('commit', '-qam', 'pause')
  head = git('rev-parse', 'HEAD')
  fs.writeFileSync(join(cwd, 'README.md'), 'Updated prose.\n')
  git('commit', '-qam', 'prose')
  proseHead = git('rev-parse', 'HEAD')
})

afterAll(() => fs.rmSync(cwd, { force: true, recursive: true }))

test('AC 3 returns unchanged when a prose-only comparison changes no flow', () => {
  expect(
    publish({ pr: undefined, body: '', recap: null }, { base: head, head: proseHead }),
  ).toMatchObject({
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
  expect(publish({ pr: undefined, body: '', recap: { ...plan.recap, ...patch } })).toMatchObject({
    status: 'invalid',
    reason: expect.stringMatching(reason),
    base,
    head,
  })
})

const publisher = fileURLToPath(new URL('../scripts/publish-flow-recap.mjs', import.meta.url))
const start = '<!-- pair:flow-recap:start -->'
const end = '<!-- pair:flow-recap:end -->'
const ghBin = join(cwd, '.git/fake-gh.mjs')
const fixture = join(cwd, '.git/pull.json')
const body = 'Closes #805\r\n\r\nHuman note  \r\n\r\n## Screenshots\r\nEarlier capture\r\n\r\n'
const planUrl = 'https://www.github.com/acme/demo/issues/805#user-content-planned-flow'
const linkTargets = markdown =>
  [...markdown.matchAll(/\]\(<?([^\s)>]+)>?\)/g)].map(([, url]) => url)

beforeAll(() => {
  fs.writeFileSync(
    ghBin,
    `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
const file = process.env.PAIR_RECAP_FIXTURE
const row = JSON.parse(readFileSync(file, 'utf8'))
const args = process.argv.slice(2)
if (args[0] !== 'api') process.exit(2)
if (args[1] === 'repos/acme/demo/branches/main') {
  console.log(JSON.stringify({ commit: { sha: row.target } }))
  process.exit(0)
}
if (!args.includes('repos/acme/demo/pulls/42')) process.exit(2)
if (args.includes('PATCH')) {
  const update = JSON.parse(readFileSync(0, 'utf8'))
  if (Object.keys(update).join() !== 'body') process.exit(3)
  row.body = update.body
  row.writes++
  writeFileSync(file, JSON.stringify(row))
}
console.log(JSON.stringify(row))
`,
  )
  fs.chmodSync(ghBin, 0o755)
})

function setPull(prBody, revisions = { base, head }) {
  fs.writeFileSync(
    fixture,
    JSON.stringify({
      body: prBody,
      writes: 0,
      target: revisions.base,
      base: { sha: base, ref: 'main', repo: { html_url: 'https://github.com/acme/demo' } },
      head: { sha: revisions.head },
    }),
  )
}

const pull = () => JSON.parse(fs.readFileSync(fixture))

function publish(input = {}, revisions = { base, head }) {
  const run = spawnSync(process.execPath, [publisher], {
    cwd,
    input: JSON.stringify({ ...plan, repo: 'acme/demo', pr: 42, ...revisions, ...input }),
    encoding: 'utf8',
    env: { ...process.env, PAIR_GH_BIN: ghBin, PAIR_RECAP_FIXTURE: fixture },
  })
  expect(run.status, run.stderr).toBe(0)
  return JSON.parse(run.stdout)
}

test('#806 AC-2 composes one Implemented recap with a plan link in a new PR body', () => {
  setPull(body)
  const result = publish({ pr: undefined, body, planUrl })
  expect(result).toMatchObject({ status: 'inserted', base, head })
  expect(result.body).toContain(body + start)
  expect(result.body.split(start)).toHaveLength(2)
  expect(result.body.split(end)).toHaveLength(2)
  expect(result.body).toContain('<details>')
  expect(result.body).toContain('```mermaid')
  expect(linkTargets(result.body)).toContain(`${plan.source}/${head}/flow.js#L1`)
  expect(pull().writes).toBe(0)
  expect.soft(result.body).toContain('Implemented')
  expect(linkTargets(result.body)).toContain(planUrl)
})

test('#806 AC-2 keeps the Implemented recap without a plan link when no plan is recorded', () => {
  const result = publish({ pr: undefined, body })
  expect(result.status).toBe('inserted')
  expect(linkTargets(result.body)).toEqual([`${plan.source}/${head}/flow.js#L1`])
  expect(result.body).toContain('Implemented')
})

test.each([
  ['malformed HTTPS', 'https://[broken#planned-flow'],
  ['non-HTTPS', 'http://github.com/acme/demo/issues/805#planned-flow'],
])('#806 AC-2 omits a %s plan URL from the PR body', (_case, url) => {
  const result = publish({ pr: undefined, body, planUrl: url })
  expect(result.body ?? '').not.toContain('#planned-flow')
})

test('AC 2 skips an identical GitHub refresh', () => {
  const composed = publish({ pr: undefined, body }).body
  setPull(composed)
  const result = publish()
  expect(result).toMatchObject({ status: 'unchanged' })
  expect(result).not.toHaveProperty('edit')
  expect(pull()).toMatchObject({ writes: 0, body: composed })
})

test('PR810-01 and AC 2 propose only the missing recap on GitHub', () => {
  setPull(body)
  const result = publish({ body: 'Stale template' })
  expect(result).toMatchObject({
    status: 'proposed',
    base,
    head,
    edit: { action: 'insert', start: body.length, end: body.length },
  })
  expect(result).not.toHaveProperty('body')
  expect(result.edit.markdown.startsWith(start + '\n')).toBe(true)
  expect(result.edit.markdown).toContain(head + '/flow.js#L1')
  expect(result.edit.markdown.endsWith(end)).toBe(true)
  expect(pull()).toMatchObject({ writes: 0, body })
})

test.each(['head', 'base'])(
  '#806 AC-2 proposes a linked Implemented recap after a %s-only change',
  moved => {
    const old = publish({ pr: undefined, body: '' }).body
    const sha = git(
      'commit-tree',
      `${moved === 'head' ? head : base}^{tree}`,
      '-p',
      moved === 'head' ? head : base,
      '-m',
      'Commit without a tree change',
    )
    const revisions = { base, head, [moved]: sha }
    const suffix = '\n\n## Classification\nReviewed locally  \n'
    const current = body + old + suffix
    setPull(current, revisions)
    const result = publish({ planUrl }, revisions)
    expect(result).toMatchObject({
      status: 'proposed',
      ...revisions,
      edit: { action: 'replace', start: body.length, end: body.length + old.length },
    })
    expect(result).not.toHaveProperty('body')
    expect(result.edit.markdown.startsWith(start + '\n')).toBe(true)
    expect(result.edit.markdown).toContain(
      `Base \`${revisions.base}\` · Head \`${revisions.head}\``,
    )
    expect(linkTargets(result.edit.markdown)).toContain(
      `${plan.source}/${revisions.head}/flow.js#L1`,
    )
    expect(result.edit.markdown.endsWith(end)).toBe(true)
    expect(pull()).toMatchObject({ writes: 0, body: current })
    const refreshed =
      current.slice(0, result.edit.start) + result.edit.markdown + current.slice(result.edit.end)
    expect(refreshed).toBe(body + result.edit.markdown + suffix)
    expect(refreshed.split(start)).toHaveLength(2)
    expect(refreshed.split(end)).toHaveLength(2)
    expect.soft(result.edit.markdown).toContain('Implemented')
    expect(linkTargets(result.edit.markdown)).toContain(planUrl)
  },
)

test('PR810-01 and AC 3 propose removal of only the previous recap for a prose-only diff', () => {
  const old = publish({ pr: undefined, body: '' }).body
  const current = body + old + '\nOutside'
  const revisions = { base: head, head: proseHead }
  setPull(current, revisions)
  const result = publish({ recap: null }, revisions)
  expect(result).toMatchObject({
    status: 'proposed',
    ...revisions,
    edit: { action: 'remove', start: body.length, end: body.length + old.length, markdown: '' },
  })
  expect(result).not.toHaveProperty('body')
  expect(pull()).toMatchObject({ writes: 0, body: current })
})

test('AC 4 leaves old evidence pinned after invalid or stale submissions', () => {
  const old = publish({ pr: undefined, body: '' }).body
  const next = proseHead
  setPull(body + old, { base, head: next })
  expect(publish()).toMatchObject({
    status: 'invalid',
    base,
    head: next,
    reason: expect.stringMatching(/moved/),
  })
  expect(publish({ recap: { ...plan.recap, diagram: 'bad' } }, { base, head: next })).toMatchObject(
    { status: 'invalid', base, head: next, reason: expect.stringMatching(/Mermaid/) },
  )
  expect(pull()).toMatchObject({ writes: 0, body: body + old })
})

test.each([
  ['incomplete', start],
  ['reversed', end + '\n' + start],
  ['duplicate', [start, end, start, end].join('\n')],
  ['fenced', ['```md', start, end, '```'].join('\n')],
])('AC 5 leaves %s markers byte-for-byte intact', (_case, markers) => {
  setPull(body + markers)
  const result = publish()
  expect(result).toMatchObject({ status: 'ambiguous', base, head })
  expect(result).not.toHaveProperty('edit')
  expect(pull()).toMatchObject({ writes: 0, body: body + markers })
})

test('#806 AC-2 and AC-3 preserve both reviewed source links across a divergent refresh', () => {
  const first = publish({ pr: undefined, body, planUrl }).body
  const firstLink = `${plan.source}/${head}/flow.js#L1`
  expect(linkTargets(first)).toContain(firstLink)

  fs.writeFileSync(join(cwd, 'flow.js'), 'if (headless) startDiscovery()\n')
  git('commit', '-qam', 'start even without an interactive session')
  const secondHead = git('rev-parse', 'HEAD')
  setPull(first, { base, head: secondHead })
  const recap = {
    ...plan.recap,
    summary: 'Start discovery when no interactive session is available.',
    diagram: 'flowchart TD\n  A["Discovery"] -->|Headless| B["Start"]',
  }
  const { status, edit } = publish({ planUrl, recap }, { base, head: secondHead })
  expect(status).toBe('proposed')
  const refreshed = first.slice(0, edit.start) + edit.markdown + first.slice(edit.end)
  const secondLink = `${plan.source}/${secondHead}/flow.js#L1`
  expect(linkTargets(refreshed)).toContain(secondLink)
  expect(linkTargets(refreshed)).toContain(planUrl)
  expect(refreshed).toContain(body + start)
  expect(pull()).toMatchObject({ writes: 0, body: first })

  const follow = link => {
    const [sha, file] = link.slice(plan.source.length + 1).split('#')[0].split('/')
    return git('show', `${sha}:${file}`)
  }
  expect(follow(firstLink)).toBe('if (headless) pauseDiscovery()')
  expect(follow(secondLink)).toBe('if (headless) startDiscovery()')
})
