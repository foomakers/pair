import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, expect, it } from 'vitest'
import { validate } from '../../src/validate'
import { checkDocs } from '../../../../scripts/workflows-docs-check.mjs'

// #846 T-3 contract: node scripts/workflows-docs-check.mjs --library DIR
// --catalog FILE --examples DIR. Exit 0 on success; otherwise print each
// missing identity or invalid example path and its validator diagnostic.
// Catalog entries contain a backticked composition identity.
const root = resolve(__dirname, '../../../..')
const shipped = resolve(root, 'packages/knowledge-hub/dataset/.pair/adoption/tech/workflows')
const scratch: string[] = []
function fixture(names: string[], entries: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'catalog-846-'))
  scratch.push(dir)
  const library = join(dir, 'library'),
    examples = join(dir, 'examples'),
    catalog = join(dir, 'catalog.md')
  mkdirSync(library)
  mkdirSync(examples)
  for (const name of names)
    copyFileSync(join(shipped, `${name}.yaml`), join(library, `${name}.yaml`))
  writeFileSync(catalog, entries.map(name => '| [`' + name + '`](source) |\n').join('\n'))
  return { dir, library, examples, catalog }
}
function check(f: ReturnType<typeof fixture>) {
  const messages: string[] = []
  const status = checkDocs(f.library, f.catalog, f.examples, (message: string) =>
    messages.push(message),
  )
  return { status, output: messages.join('\n') }
}
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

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
  writeFileSync(
    f.catalog,
    '| [`quick`](source) |\n| [`classify-risk`](source) |\n| [`delivery`](source) |\n',
  )
  expect(check(f).status).toBe(0)
})
it('#846 AC-3: project-local overrides are excluded', () => {
  const f = fixture(['quick'], ['quick'])
  const local = join(f.dir, '.pair/adoption/tech/workflows')
  mkdirSync(local, { recursive: true })
  copyFileSync(join(shipped, 'delivery.yaml'), join(local, 'local-only.yaml'))
  expect(check(f).status).toBe(0)
})
it('#846 AC-4: validates published example sources', () => {
  const f = fixture(['quick', 'classify-risk'], ['quick', 'classify-risk'])
  copyFileSync(
    resolve(root, 'apps/website/content/docs/workflows/examples.mdx'),
    join(f.examples, 'examples.mdx'),
  )
  expect(check(f).status).toBe(0)
})
it('#846 AC-4: invalid YAML identifies the example and diagnostic', () => {
  const f = fixture([], [])
  writeFileSync(join(f.examples, 'broken.yaml'), 'steps: [')
  const result = check(f)
  expect(result.status).not.toBe(0)
  expect(result.output).toContain('broken.yaml')
  expect(result.output).toMatch(/yaml|pars|syntax/i)
})
it('#846 AC-4: unknown composition reference identifies example and reference', () => {
  const f = fixture([], [])
  const text = readFileSync(join(shipped, 'quick.yaml'), 'utf8')
    .replace('name: quick', 'name: unknown')
    .replace('uses: classify-risk', 'uses: nonexistent-composition')
  writeFileSync(join(f.examples, 'unknown.yaml'), text)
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
  writeFileSync(f.catalog, '| Name | Purpose |\n| --- | --- |\n| `quick` | Workflow |\n')
  expect(check(f).status).toBe(0)
})

it.each(['examples.mdx', 'run.mdx'])('#846 T-3: validates complete workflows in %s', file => {
  const f = fixture([], [])
  writeFileSync(join(f.examples, file), '```yaml\nname: broken\nsteps: [\n```\n')
  const result = check(f)
  expect(result.status).not.toBe(0)
  expect(result.output).toContain(file)
  expect(result.output).toMatch(/yaml|pars|syntax/i)
})

it('#846 T-3: discovers complete workflows in nested published pages', () => {
  const f = fixture([], [])
  const nested = join(f.examples, 'guides')
  mkdirSync(nested)
  writeFileSync(join(nested, 'other.mdx'), '```yaml\nname: broken\nsteps: [\n```\n')
  const result = check(f)
  expect(result.status).not.toBe(0)
  expect(result.output).toContain('other.mdx')
})

it('#846 T-3: explicitly marked partial snippets are not validated as complete workflows', () => {
  const f = fixture([], [])
  writeFileSync(join(f.examples, 'run.mdx'), '```yaml partial\nsteps:\n  - id: example\n```\n')
  expect(check(f).status).toBe(0)
})

it('#846 T-3: unmarked partial snippets cannot silently bypass validation', () => {
  const f = fixture([], [])
  writeFileSync(join(f.examples, 'run.mdx'), '```yaml\nsteps:\n  - id: example\n```\n')
  const result = check(f)
  expect(result.status).not.toBe(0)
  expect(result.output).toContain('run.mdx')
})

it('#846 T-3: other YAML fence metadata does not exempt a complete workflow', () => {
  const f = fixture([], [])
  writeFileSync(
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
    const file = resolve(
      root,
      'apps/website/content/docs',
      directory,
      'regression-846-temporary.mdx',
    )
    writeFileSync(file, '```yaml\nname: broken\nsteps: [\n```\n', { flag: 'wx' })
    try {
      const run = spawnSync(process.execPath, [resolve(root, 'scripts/workflows-docs-check.mjs')], {
        encoding: 'utf8',
      })
      expect(run.status).not.toBe(0)
      expect(run.stderr).toContain('regression-846-temporary.mdx')
      expect(run.stderr).toMatch(/yaml|pars|syntax/i)
    } finally {
      rmSync(file, { force: true })
    }
  },
  30000,
)
