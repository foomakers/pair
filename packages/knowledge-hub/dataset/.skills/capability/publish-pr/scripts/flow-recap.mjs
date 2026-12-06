import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const SHA = /^[0-9a-f]{40}$/
const LABEL = String.raw`[\p{L}\p{N} .,?!:()'/_+–-]{1,120}`
const NODE = String.raw`([A-Z][A-Z0-9]*)(?:\["(${LABEL})"\]|\{"(${LABEL})"\})?`
const EDGE = new RegExp(String.raw`^  ${NODE} -->(?:\|${LABEL}\|)? ${NODE}$`, 'u')
const SUMMARY = new RegExp(String.raw`^[\p{L}\p{N} .,?!:()'/_+–-]{1,240}$`, 'u')

function diagramEdges(diagram) {
  const [header, ...lines] = typeof diagram === 'string' ? diagram.split('\n') : []
  if (header !== 'flowchart TD' || lines.length === 0 || lines.length > 20) {
    throw new Error('Invalid Mermaid: expected flowchart TD with 1–20 edges')
  }
  const nodes = new Map()
  return lines.map(line => {
    const match = EDGE.exec(line)
    if (!match) throw new Error('Invalid Mermaid edge')
    const [, from, fromBox, fromDecision, to, toBox, toDecision] = match
    for (const [id, box, decision] of [
      [from, fromBox, fromDecision],
      [to, toBox, toDecision],
    ]) {
      const label = box ?? decision
      if (label !== undefined) {
        const node = { label, decision: decision !== undefined }
        const previous = nodes.get(id)
        if (previous && (previous.label !== node.label || previous.decision !== node.decision)) {
          throw new Error('Invalid Mermaid: conflicting node definitions')
        }
        nodes.set(id, node)
      }
      if (!nodes.has(id)) throw new Error('Invalid Mermaid: define each node on its first edge')
    }
    return `${nodes.get(from).label} → ${nodes.get(to).label}`
  })
}

const git = (...args) =>
  execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 8 * 1024 * 1024,
  })

function changedLine(diff, side, start, end) {
  return diff.split('\n').some(line => {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (!hunk) return false
    const [first, count = '1'] = side === 'head' ? hunk.slice(3, 5) : hunk.slice(1, 3)
    const last = Number(first) + Number(count) - 1
    return Number(count) > 0 && start <= last && end >= Number(first)
  })
}

function branchLink(branch, { base, head, source }) {
  const { side, path, start, end } = branch ?? {}
  if (
    !['before', 'head'].includes(side) ||
    typeof path !== 'string' ||
    path.split('/').some(part => !part || part === '.' || part === '..') ||
    /[\u0000-\u001f\u007f]/.test(path) ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 1 ||
    end < start ||
    end - start >= 20
  )
    throw new Error('Invalid branch source range')

  const diff = git(
    '--literal-pathspecs',
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '--unified=0',
    base,
    head,
    '--',
    path,
  )
  if (!changedLine(diff, side, start, end))
    throw new Error('Branch has no changed source in its cited range')
  const revision = side === 'head' ? head : base
  const lines = git('cat-file', 'blob', `${revision}:${path}`).split(/\n(?!$)/).length
  if (end > lines) throw new Error('Branch range extends past the source')
  return `${source}/${revision}/${path.split('/').map(encodeURIComponent).join('/')}#L${start}${end === start ? '' : `-L${end}`}`
}

export function verifyRecap({ base, head, source, recap }) {
  const comparison = { base, head }
  try {
    if (
      typeof base !== 'string' ||
      typeof head !== 'string' ||
      !SHA.test(base) ||
      !SHA.test(head)
    ) {
      throw new Error('Expected full base and head commit SHAs')
    }
    const mergeBase = git('merge-base', base, head).trim()
    if (recap === null) return { status: 'unchanged', ...comparison }
    const { summary, diagram, branches } = recap ?? {}
    const edges = diagramEdges(diagram)
    const url = new URL(source)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw new Error('Expected an HTTPS source link prefix')
    }
    if (typeof summary !== 'string' || !SUMMARY.test(summary) || !summary.trim()) {
      throw new Error('Expected a plain-text recap summary')
    }
    if (!Array.isArray(branches) || branches.length !== edges.length) {
      throw new Error('Expected one source range for each Mermaid edge')
    }
    const links = branches.map((branch, index) => {
      try {
        return branchLink(branch, { base: mergeBase, head, source: url.href.replace(/\/$/, '') })
      } catch (error) {
        throw new Error(`Branch ${index + 1} (${edges[index]}): ${error.message}`)
      }
    })
    return { status: 'verified', ...comparison, mergeBase, summary, diagram, edges, links }
  } catch (error) {
    return { status: 'invalid', ...comparison, reason: error.message }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const request = JSON.parse(readFileSync(0, 'utf8'))
  console.log(JSON.stringify(verifyRecap(request)))
}
