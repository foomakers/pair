import { createRequire } from 'node:module'
import { resolve, join, basename, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const require = createRequire(resolve(root, 'packages/workflows/package.json'))
require('ts-node').register({
  transpileOnly: true,
  project: resolve(root, 'packages/workflows/tsconfig.json'),
})
const { validate } = require('./src/validate')
const { isSafeText } = require('./src/cli/session-project')
const { fileSystemService } = require('@pair/content-ops/file-system')
const skillsRoot = resolve(root, 'packages/knowledge-hub/dataset/.skills')
const externalSkills = new Set([
  'grill-with-docs',
  'prototype',
  'to-spec',
  'to-tickets',
  'implement-spec',
  'code-review',
  'retro',
])
const externalExamples = new Set([
  resolve(root, 'apps/website/content/docs/guides/matt-pocock-flow.mdx/pocock-feature.yaml'),
  resolve(root, 'apps/website/content/examples/pocock-feature.yaml'),
])
function distributedSkill(name) {
  const match = /^pair-(capability|process|workflow)-(.+)$/.exec(name)
  const path =
    name === 'pair-next'
      ? join(skillsRoot, 'next/SKILL.md')
      : match && join(skillsRoot, match[1], match[2], 'SKILL.md')
  return !!path && fileSystemService.existsSync(path)
}
export function checkDocs(
  library,
  catalog,
  examples,
  report = console.error,
  fs = fileSystemService,
) {
  const names = fs
    .readdirSync(library)
    .map(entry => entry.name)
    .filter(f => /\.ya?ml$/.test(f))
    .map(f => basename(f).replace(/\.ya?ml$/, ''))
  const catalogText = fs.readFileSync(catalog)
  let failed = false
  for (const name of names) {
    if (
      !catalogText.split('\n').some(
        line =>
          line.startsWith('|') &&
          (line.split('|')[1].trim() === '`' + name + '`' ||
            line
              .split('|')[1]
              .trim()
              .startsWith('[`' + name + '`](')),
      )
    ) {
      report(`Missing catalog entry: ${name}`)
      failed = true
    }
  }
  const files = filesUnder(examples)
  const downloads = join(dirname(examples), 'examples')
  if (basename(examples) === 'docs' && fs.existsSync(downloads)) files.push(...filesUnder(downloads))
  const examplesByPage = new Map()
  for (const file of files.filter(file => /\.mdx?$/.test(file))) {
    const examplesByName = new Map()
    examplesByPage.set(file, examplesByName)
    for (const match of fs.readFileSync(file).matchAll(/```yaml([^\n]*)\n([\s\S]*?)```/g)) {
      if (
        match[1]
          .trim()
          .split(/\s+/)
          .some(tag => tag === 'partial' || tag === 'non-workflow')
      )
        continue
      try {
        const name = require('yaml').parse(match[2])?.name
        if (typeof name === 'string') {
          if (examplesByName.has(name)) {
            report(`${file}: duplicate inline workflow: ${name}`)
            failed = true
          }
          examplesByName.set(name, { file: join(file, name + '.yaml'), text: match[2] })
        }
      } catch {}
    }
  }
  const deps = {
    skillExists: distributedSkill,
    gateKeys: ['quality-gate', 'smoke-tests', 'seal-check'],
    gateTargets: ['pr', 'increment', 'story', 'branch', 'release'],
    launchInputs: ['card', 'pr', 'head', 'branch', 'findings'],
    isSafeText,
  }
  function check(text, file) {
    const result = validate(text, file, {
      ...deps,
      resolveWorkflow: name => {
        if (!/^[a-zA-Z0-9_-]+$/.test(name)) return undefined
        const source = join(library, name + '.yaml')
        return fs.existsSync(source)
          ? { file: source, text: fs.readFileSync(source) }
          : examplesByPage.get(dirname(file))?.get(name)
      },
      skillExists: name =>
        distributedSkill(name) || (externalExamples.has(resolve(file)) && externalSkills.has(name)),
    })
    for (const error of result.errors) {
      report(
        `${file}: ${error.problem?.includes('is not installed') ? 'unknown skill: ' : ''}${JSON.stringify(error)}`,
      )
      failed = true
    }
  }
  function filesUnder(path) {
    return fs.statSync(path).isDirectory()
      ? fs.readdirSync(path).flatMap(entry => filesUnder(join(path, entry.name)))
      : [path]
  }
  for (const file of files) {
    const text = fs.readFileSync(file)
    if (/\.ya?ml$/.test(file)) check(text, file)
    if (/\.mdx?$/.test(file))
      for (const match of text.matchAll(/```yaml([^\n]*)\n([\s\S]*?)```/g)) {
        if (
          match[1]
            .trim()
            .split(/\s+/)
            .some(tag => tag === 'partial' || tag === 'non-workflow')
        )
          continue
        let name
        try {
          name = require('yaml').parse(match[2])?.name
        } catch {}
        check(match[2], join(file, (typeof name === 'string' ? name : 'example') + '.yaml'))
      }
  }
  return failed ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const arg = (name, fallback) =>
    process.argv.includes(name)
      ? resolve(process.argv[process.argv.indexOf(name) + 1])
      : resolve(root, fallback)
  process.exitCode = checkDocs(
    arg('--library', 'packages/knowledge-hub/dataset/.pair/adoption/tech/workflows'),
    arg('--catalog', 'apps/website/content/docs/reference/workflow-library.mdx'),
    arg('--examples', 'apps/website/content/docs'),
  )
}
