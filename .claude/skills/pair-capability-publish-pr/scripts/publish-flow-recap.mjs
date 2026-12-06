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

function verifiedPlanUrl(value) {
  if (
    typeof value !== 'string' ||
    !/^https:\/\/[^/]/i.test(value) ||
    /[\u0000-\u001f\u007f\s<>\\]/.test(value) ||
    !URL.canParse(value)
  ) {
    return null
  }
  const { username, password } = new URL(value)
  return username || password ? null : value
}

function render({ summary, diagram, base, head, mergeBase, edges, links }, planUrl) {
  const evidence = edges.map((edge, index) => `- [${edge}](<${links[index]}>)`).join('\n')
  return [
    START,
    '',
    '## Flow recap',
    '',
    summary,
    '',
    ...(planUrl ? [`[Planned flow](<${planUrl}>)`, ''] : []),
    '<details>',
    '<summary>Implemented flow</summary>',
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
  const propose = (action, start, end, markdown) => ({
    status: 'proposed',
    ...comparison,
    edit: { action, start, end, markdown },
  })
  const unchanged = { status: 'unchanged', ...comparison }
  let span
  try {
    span = markerSpan(body)
  } catch (error) {
    return { status: 'ambiguous', ...comparison, reason: error.message }
  }
  const verified = verifyRecap(input)
  if (verified.status === 'invalid') return verified
  if (verified.status === 'unchanged') {
    return span ? propose('remove', ...span, '') : unchanged
  }
  const section = render(verified, verifiedPlanUrl(input.planUrl))
  if (!span) {
    if (openFence(body)) return propose('insert', 0, 0, section + '\n\n')
    const separator = !body || /\n\r?\n$/.test(body) ? '' : body.endsWith('\n') ? '\n' : '\n\n'
    return propose('insert', body.length, body.length, separator + section)
  }
  return body.slice(...span) === section ? unchanged : propose('replace', ...span, section)
}

async function publish(input) {
  const { pr, repo, base, head } = input
  try {
    if (pr === undefined) {
      const { body } = input
      if (typeof body !== 'string') throw new Error('Expected the composed PR body')
      const { edit, ...result } = planPatch(body, input)
      if (!edit) return { ...result, body }
      const { action, start, end, markdown } = edit
      const status = { insert: 'inserted', replace: 'replaced', remove: 'removed' }[action]
      return { ...result, status, body: body.slice(0, start) + markdown + body.slice(end) }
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
    return planPatch(live.body, { ...input, source: live.source })
  } catch (error) {
    return { status: 'invalid', base, head, reason: error.message }
  }
}

console.log(JSON.stringify(await publish(JSON.parse(await text(process.stdin)))))
