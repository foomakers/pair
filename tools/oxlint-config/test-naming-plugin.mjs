import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const baselineFile = new URL('./test-naming-baseline.json', import.meta.url)
const TEST = /^(.+?)(?:\.(integration|e2e|ct))?\.test\.(?:[cm]?[jt]sx?)$/
const SOURCE = ['ts', 'tsx', 'js', 'mjs', 'cjs']

// <file>.test.ts unit | <file>.{integration,e2e,ct}.test.ts | index.test.ts | <module-dir>.test.ts
// | anything under contracts/ (external-artifact checks) | conformance/ (skill evals, own card).
export function testNameProblem(file) {
  const name = basename(file)
  const m = name.match(TEST)
  if (!m) return null
  const dir = dirname(file)
  const parts = dir.split(sep)
  if (parts.includes('contracts') || parts.includes('conformance')) return null
  const stem = m[1]
  if (SOURCE.some(e => existsSync(join(dir, stem + '.' + e)))) return null
  if (stem === basename(dir)) return null
  return `${name}: no sibling source "${stem}.<ext>"; name it after the module file, the module dir, or move it to contracts/`
}

export const rel = file => relative(repo, file).split(sep).join('/')
export const baseline = () => new Set(JSON.parse(readFileSync(baselineFile, 'utf8')))

export default {
  meta: { name: 'pair-test' },
  rules: {
    'file-name': {
      meta: { type: 'problem', schema: [], messages: { v: '{{msg}}' } },
      create(context) {
        const problem = testNameProblem(context.filename)
        const listed = baseline().has(rel(context.filename))
        return {
          Program(node) {
            if (problem && !listed) context.report({ node, messageId: 'v', data: { msg: problem } })
            if (!problem && listed)
              context.report({ node, messageId: 'v', data: { msg: 'conforms now: remove it from tools/oxlint-config/test-naming-baseline.json' } })
          },
        }
      },
    },
  },
}
