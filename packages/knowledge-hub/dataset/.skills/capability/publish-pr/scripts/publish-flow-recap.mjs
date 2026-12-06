import { basename, dirname } from 'node:path'
import { text } from 'node:stream/consumers'
import { fileURLToPath } from 'node:url'
import { verifyRecap } from './flow-recap.mjs'

const START = '<!-- pair:flow-recap:start -->'
const END = '<!-- pair:flow-recap:end -->'

function openFence(body) {
  let open
  for (const line of body.split('\n')) {
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.trimEnd())
    if (!fence) continue
    const [, marker, info] = fence
    if (!open) {
      if (marker[0] !== '`' || !info.includes('`')) open = marker
    } else if (marker.startsWith(open) && !info.trim()) {
      open = undefined
    }
  }
  return open
}

function markerSpan(body) {
  const start = body.indexOf(START)
  const end = body.indexOf(END)
  if (start === -1 && end === -1) return null
  const onOwnLine = (mark, offset) =>
    (offset === 0 || body[offset - 1] === '\n') &&
    /^(?:\r?\n|$)/.test(body.slice(offset + mark.length)) &&
    !openFence(body.slice(0, offset))
  if (
    start < 0 ||
    end <= start ||
    body.lastIndexOf(START) !== start ||
    body.lastIndexOf(END) !== end ||
    !onOwnLine(START, start) ||
    !onOwnLine(END, end)
  ) {
    throw new Error('Ambiguous flow recap markers')
  }
  return [start, end + END.length]
}

function render({ summary, diagram, base, head, mergeBase, edges, links }) {
  const evidence = edges.map((edge, index) => `- [${edge}](<${links[index]}>)`).join('\n')
  return [
    START,
    '',
    '## Flow recap',
    '',
    summary,
    '',
    '<details>',
    '<summary>View changed flow</summary>',
    '',
    '```mermaid',
    diagram,
    '```',
    '',
    `Base \`${base}\` · Head \`${head}\``,
    ...(mergeBase === base ? [] : [`Diff starts at merge base \`${mergeBase}\``]),
    '',
    evidence,
    '',
    '</details>',
    '',
    END,
  ].join('\n')
}

function planPatch(body, input) {
  const { base, head } = input
  const comparison = { base, head }
  let span
  try {
    span = markerSpan(body)
  } catch (error) {
    return { status: 'ambiguous', ...comparison, reason: error.message, body }
  }
  const verified = verifyRecap(input)
  if (verified.status === 'invalid') return { ...verified, body }
  if (verified.status === 'unchanged') {
    return span
      ? { status: 'removed', ...comparison, body: body.slice(0, span[0]) + body.slice(span[1]) }
      : { status: 'unchanged', ...comparison, body }
  }
  const section = render(verified)
  if (!span) {
    if (openFence(body)) return { status: 'inserted', ...comparison, body: section + '\n\n' + body }
    const separator = !body || /\n\r?\n$/.test(body) ? '' : body.endsWith('\n') ? '\n' : '\n\n'
    return { status: 'inserted', ...comparison, body: body + separator + section }
  }
  const next = body.slice(0, span[0]) + section + body.slice(span[1])
  return { status: next === body ? 'unchanged' : 'replaced', ...comparison, body: next }
}

async function publish(input) {
  const { pr, repo, base, head } = input
  try {
    if (pr === undefined) {
      if (typeof input.body !== 'string') throw new Error('Expected the composed PR body')
      return planPatch(input.body, input)
    }
    const skill = basename(dirname(dirname(fileURLToPath(import.meta.url))))
    const workflow = skill === 'publish-pr' ? 'workflow' : skill.replace(/publish-pr$/, 'workflow')
    const { bindHosts } = await import(`../../${workflow}/scripts/host/index.mjs`)
    const { code } = bindHosts()
    const live = code.readPrBody({ pr, repo })
    if (live.base !== base || live.head !== head) {
      return {
        status: 'invalid',
        base: live.base,
        head: live.head,
        reason: `PR comparison moved since ${base}...${head}`,
      }
    }
    const { body, ...result } = planPatch(live.body, { ...input, source: live.source })
    if (body === live.body) return result
    // The host must enforce the expected body and comparison in the write itself.
    const written = code.writePrBody({ pr, repo, expected: live, body })
    return written.confirmed ? result : { status: 'invalid', base, head, reason: written.reason }
  } catch (error) {
    return { status: 'invalid', base, head, reason: error.message }
  }
}

console.log(JSON.stringify(await publish(JSON.parse(await text(process.stdin)))))
