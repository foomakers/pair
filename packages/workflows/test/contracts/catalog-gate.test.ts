import { fileSystemService as disk, InMemoryFileSystemService } from '@pair/content-ops'
import { resolve, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  symlinkSync,
  rmSync,
  writeFileSync,
  realpathSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { validate } from '../../src/validate'
import { checkDocs } from '../../../../scripts/workflows-docs-check.mjs'

// #846 T-3 contract: node scripts/workflows-docs-check.mjs --library DIR
// --catalog FILE --examples DIR. Exit 0 on success; otherwise print each
// missing identity or invalid example path and its validator diagnostic.
// Catalog entries contain a backticked composition identity.
const root = resolve(__dirname, '../../../..')
const shipped = resolve(root, 'packages/knowledge-hub/dataset/.pair/adoption/tech/workflows')
const fs = new InMemoryFileSystemService({}, '/', '/')
let sequence = 0
function fixture(names: string[], entries: string[]) {
  const dir = `/catalog-846-${sequence++}`
  fs.mkdirSync(dir)
  const library = join(dir, 'library'),
    examples = join(dir, 'examples'),
    catalog = join(dir, 'catalog.md')
  fs.mkdirSync(library)
  fs.mkdirSync(examples)
  for (const name of names)
    fs.writeFileSync(
      join(library, `${name}.yaml`),
      disk.readFileSync(join(shipped, `${name}.yaml`)),
    )
  fs.writeFileSync(
    catalog,
    entries.map(name => '| [`' + name + '`](source) |\n').join('\n') || '\n',
  )
  return { dir, library, examples, catalog }
}
function check(f: ReturnType<typeof fixture>) {
  const messages: string[] = []
  const status = checkDocs(
    f.library,
    f.catalog,
    f.examples,
    (message: string) => messages.push(message),
    fs,
  )
  return { status, output: messages.join('\n') }
}
it('#846 AC-3: empty shipped library passes', () => {
  expect(check(fixture([], [])).status).toBe(0)
})
it('#846 AC-3: complete shipped library passes', () => {
  expect(check(fixture(['quick', 'classify-risk'], ['quick', 'classify-risk'])).status).toBe(0)
})
it('#846 AC-3: names all missing compositions and passes after documentation is restored', () => {
  const f = fixture(['quick', 'classify-risk', 'delivery'], ['quick'])
  const missing = check(f)
  expect(missing.status).not.toBe(0)
  expect(missing.output).toContain('classify-risk')
  expect(missing.output).toContain('delivery')
  fs.writeFileSync(
    f.catalog,
    '| [`quick`](source) |\n| [`classify-risk`](source) |\n| [`delivery`](source) |\n',
  )
  expect(check(f).status).toBe(0)
})
it('#846 AC-3: project-local overrides are excluded', () => {
  const f = fixture(['quick'], ['quick'])
  const local = join(f.dir, '.pair/adoption/tech/workflows')
  fs.mkdirSync(local, { recursive: true })
  fs.writeFileSync(
    join(local, 'local-only.yaml'),
    disk.readFileSync(join(shipped, 'delivery.yaml')),
  )
  expect(check(f).status).toBe(0)
})
it('#846 AC-4: validates published example sources', () => {
  const f = fixture(['quick', 'classify-risk'], ['quick', 'classify-risk'])
  fs.writeFileSync(
    join(f.examples, 'examples.mdx'),
    disk.readFileSync(resolve(root, 'apps/website/content/docs/workflows/examples.mdx')),
  )
  expect(check(f).status).toBe(0)
})
it('#846 AC-4: invalid YAML identifies the example and diagnostic', () => {
  const f = fixture([], [])
  fs.writeFileSync(join(f.examples, 'broken.yaml'), 'steps: [')
  const result = check(f)
  expect(result.status).not.toBe(0)
  expect(result.output).toContain('broken.yaml')
  expect(result.output).toMatch(/yaml|pars|syntax/i)
})
it('#846 AC-4: unknown composition reference identifies example and reference', () => {
  const f = fixture([], [])
  const text = disk
    .readFileSync(join(shipped, 'quick.yaml'))
    .replace('name: quick', 'name: unknown')
    .replace('uses: classify-risk', 'uses: nonexistent-composition')
  fs.writeFileSync(join(f.examples, 'unknown.yaml'), text)
  const result = check(f)
  expect(result.status).not.toBe(0)
  expect(result.output).toContain('unknown.yaml')
  expect(result.output).toContain('nonexistent-composition')
})
it('#846 AC-4 control: authoritative validator rejects invalid YAML', () => {
  const options = {
    skillExists: () => true,
    gateKeys: [],
    launchInputs: ['card', 'pr', 'head'],
    isSafeText: () => true,
  }
  expect(validate('steps: [', 'broken.yaml', options).errors.length).toBeGreaterThan(0)
})

it('#846 AC-3 and AC-4: distributed catalog and published examples pass', () => {
  const run = spawnSync(process.execPath, [resolve(root, 'scripts/workflows-docs-check.mjs')], {
    encoding: 'utf8',
  })
  expect(run.stderr).toBe('')
  expect(run.status).toBe(0)
}, 30000)

it('#846 AC-3: catalog accepts identities in the reference table', () => {
  const f = fixture(['quick'], [])
  fs.writeFileSync(f.catalog, '| Name | Purpose |\n| --- | --- |\n| `quick` | Workflow |\n')
  expect(check(f).status).toBe(0)
})

it.each(['examples.mdx', 'run.mdx'])('#846 T-3: validates complete workflows in %s', file => {
  const f = fixture([], [])
  fs.writeFileSync(join(f.examples, file), '```yaml\nname: broken\nsteps: [\n```\n')
  const result = check(f)
  expect(result.status).not.toBe(0)
  expect(result.output).toContain(file)
  expect(result.output).toMatch(/yaml|pars|syntax/i)
})

it('#846 T-3: discovers complete workflows in nested published pages', () => {
  const f = fixture([], [])
  const nested = join(f.examples, 'guides')
  fs.mkdirSync(nested)
  fs.writeFileSync(join(nested, 'other.mdx'), '```yaml\nname: broken\nsteps: [\n```\n')
  const result = check(f)
  expect(result.status).not.toBe(0)
  expect(result.output).toContain('other.mdx')
})

it('#846 T-3: explicitly marked partial snippets are not validated as complete workflows', () => {
  const f = fixture([], [])
  fs.writeFileSync(join(f.examples, 'run.mdx'), '```yaml partial\nsteps:\n  - id: example\n```\n')
  expect(check(f).status).toBe(0)
})

it('#846 T-3: unmarked partial snippets cannot silently bypass validation', () => {
  const f = fixture([], [])
  fs.writeFileSync(join(f.examples, 'run.mdx'), '```yaml\nsteps:\n  - id: example\n```\n')
  const result = check(f)
  expect(result.status).not.toBe(0)
  expect(result.output).toContain('run.mdx')
})

it('#846 T-3: other YAML fence metadata does not exempt a complete workflow', () => {
  const f = fixture([], [])
  fs.writeFileSync(
    join(f.examples, 'run.mdx'),
    '```yaml title="workflow"\nname: broken\nsteps: [\n```\n',
  )
  const result = check(f)
  expect(result.status).not.toBe(0)
  expect(result.output).toContain('run.mdx')
})

it.each(['reference', 'guides'])(
  '#846 T-3: default gate validates a published workflow in %s',
  directory => {
    const temp = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-docs-')))
    try {
      mkdirSync(join(temp, 'scripts'))
      copyFileSync(
        resolve(root, 'scripts/workflows-docs-check.mjs'),
        join(temp, 'scripts/workflows-docs-check.mjs'),
      )
      symlinkSync(resolve(root, 'scripts/src'), join(temp, 'scripts/src'))
      symlinkSync(resolve(root, 'packages'), join(temp, 'packages'))
      const docs = join(temp, 'apps/website/content/docs')
      mkdirSync(join(docs, 'reference'), { recursive: true })
      mkdirSync(join(docs, directory), { recursive: true })
      copyFileSync(
        resolve(root, 'apps/website/content/docs/reference/workflow-library.mdx'),
        join(docs, 'reference/workflow-library.mdx'),
      )
      writeFileSync(
        join(docs, directory, 'regression-846-temporary.mdx'),
        '```yaml\nname: broken\nsteps: [\n```\n',
      )
      const run = spawnSync(process.execPath, [join(temp, 'scripts/workflows-docs-check.mjs')], {
        encoding: 'utf8',
      })
      expect(run.status).not.toBe(0)
      expect(run.stderr).toContain('regression-846-temporary.mdx')
      expect(run.stderr).toMatch(/yaml|pars|syntax/i)
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  },
  30000,
)

// #846 AC4: unknown skill references must fail with actionable diagnostics.
it('#846 AC-4: rejects an unknown skill and identifies its example', () => {
  const f = fixture([], [])
  fs.writeFileSync(
    join(f.examples, 'skill.yaml'),
    `version: 1
name: skill
steps:
  assess:
    kind: classify
    skill: imaginary-skill-xyz
    outputs: { tier: [risk:green, risk:red] }
    escalate: { failed: stop, blocked: stop }
`,
  )
  const result = check(f)
  expect(result.output).toContain('skill.yaml')
  expect(result.output).toContain('imaginary-skill-xyz')
  expect(result.output).toMatch(/unknown|missing|not found|does not exist/i)
  expect(result.status).not.toBe(0)
})

it('#846 AC-4 control: accepts an existing skill reference', () => {
  const f = fixture([], [])
  fs.writeFileSync(
    join(f.examples, 'skill.yaml'),
    `version: 1
name: skill
steps:
  assess:
    kind: classify
    skill: pair-capability-classify
    outputs: { tier: [risk:green, risk:red] }
    escalate: { failed: stop, blocked: stop }
`,
  )
  const result = check(f)
  expect(result.output).toBe('')
  expect(result.status).toBe(0)
})

// #846 AC-4: external prerequisites are scoped to the documented example.
it.each([
  'grill-with-docs',
  'prototype',
  'to-spec',
  'to-tickets',
  'implement-spec',
  'code-review',
  'retro',
])('#846 AC-4: permits declared external skill %s only in the Pocock example', skill => {
  const f = fixture([], [])
  const text = `version: 1
name: pocock-feature
steps:
  assess:
    kind: classify
    skill: ${skill}
    outputs: { tier: [risk:green, risk:red] }
    escalate: { failed: stop, blocked: stop }
`
  const guide = resolve(root, 'apps/website/content/docs/guides/matt-pocock-flow.mdx')
  fs.mkdirSync(guide, { recursive: true })
  fs.writeFileSync(join(guide, 'pocock-feature.yaml'), text)
  const messages: string[] = []
  expect(
    checkDocs(f.library, f.catalog, guide, (message: string) => messages.push(message), fs),
  ).toBe(0)
  fs.writeFileSync(
    join(f.examples, 'other.yaml'),
    text.replace('name: pocock-feature', 'name: other'),
  )
  expect(check(f).output).toContain(skill)
  fs.writeFileSync(join(guide, 'pocock-feature.yaml'), text.replace(skill, 'undeclared-external'))
  expect(
    checkDocs(f.library, f.catalog, guide, (message: string) => messages.push(message), fs),
  ).not.toBe(0)
  expect(messages.join(' ')).toContain('undeclared-external')
})

// #846 PR 865 review: AC-4 validates the workflows a reader can actually run.
it('#846 AC-4: rejects includes that escape the shipped library', () => {
  const f = fixture([], [])
  fs.writeFileSync(
    join(f.dir, 'outside.yaml'),
    disk
      .readFileSync(join(shipped, 'classify-risk.yaml'))
      .replace('name: classify-risk', 'name: outside'),
  )
  const text = disk
    .readFileSync(join(shipped, 'quick.yaml'))
    .replace('uses: classify-risk', 'uses: ../outside')
  fs.writeFileSync(join(f.examples, 'quick.yaml'), text)
  const result = check(f)
  expect(result.status).not.toBe(0)
  expect(result.output).toContain('../outside')
})

it('#846 AC-4: rejects unsafe agent text in examples', () => {
  const f = fixture(['classify-risk'], ['classify-risk'])
  const text = disk
    .readFileSync(join(shipped, 'quick.yaml'))
    .replace('mode: reassess', 'mode: "$(unsafe)"')
  fs.writeFileSync(join(f.examples, 'quick.yaml'), text)
  const result = check(f)
  expect(result.status).not.toBe(0)
  expect(result.output).toMatch(/safe/i)
})

it('#846 AC-4: checks the published Pocock download alongside documentation', () => {
  const f = fixture([], [])
  const content = join(f.dir, 'content')
  const docs = join(content, 'docs')
  const examples = join(content, 'examples')
  fs.mkdirSync(docs, { recursive: true })
  fs.mkdirSync(examples)
  fs.writeFileSync(join(examples, 'pocock-feature.yaml'), 'steps: [')
  const messages: string[] = []
  const status = checkDocs(
    f.library,
    f.catalog,
    docs,
    (message: string) => messages.push(message),
    fs,
  )
  expect(status).not.toBe(0)
  expect(messages.join('\n')).toContain('pocock-feature.yaml')
})

it('#846 AC-4: an inline workflow on another page cannot satisfy an include', () => {
  const f = fixture([], [])
  const included = disk.readFileSync(join(shipped, 'classify-risk.yaml'))
  const parent = disk.readFileSync(join(shipped, 'quick.yaml'))
  fs.writeFileSync(join(f.examples, 'one.mdx'), '```yaml\n' + included + '\n```\n')
  fs.writeFileSync(join(f.examples, 'two.mdx'), '```yaml\n' + parent + '\n```\n')
  const result = check(f)
  expect(result.status).not.toBe(0)
  expect(result.output).toContain('classify-risk')
})

it('#846 AC-4: duplicate inline workflow names are diagnosed', () => {
  const f = fixture([], [])
  const text = disk.readFileSync(join(shipped, 'classify-risk.yaml'))
  fs.writeFileSync(
    join(f.examples, 'duplicates.mdx'),
    '```yaml\n' + text + '\n```\n```yaml\n' + text + '\n```\n',
  )
  const result = check(f)
  expect(result.status).not.toBe(0)
  expect(result.output).toMatch(/duplicate/i)
})

it('#846 AC-4: same-page inline workflow cannot substitute for a missing include file', () => {
  const f = fixture([], [])
  const included = disk.readFileSync(join(shipped, 'classify-risk.yaml'))
  const parent = disk.readFileSync(join(shipped, 'quick.yaml'))
  fs.writeFileSync(
    join(f.examples, 'same.mdx'),
    '```yaml\n' + included + '\n```\n```yaml\n' + parent + '\n```\n',
  )
  const result = check(f)
  expect(result.status).not.toBe(0)
  expect(result.output).toContain('classify-risk')
})

it('#846 AC-4: reports an include targeting a YAML directory', () => {
  const f = fixture([], [])
  fs.mkdirSync(join(f.library, 'classify-risk.yaml'))
  fs.writeFileSync(join(f.examples, 'quick.yaml'), disk.readFileSync(join(shipped, 'quick.yaml')))
  const result = check(f)
  expect(result.status).not.toBe(0)
  expect(result.output).toContain('quick.yaml')
  expect(result.output).toContain('classify-risk')
})
