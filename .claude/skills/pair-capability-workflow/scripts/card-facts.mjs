import { readFileSync } from 'node:fs'
import { bindHosts, declarationText, findAdoptionFile } from './host/index.mjs'

const hostDetail = e => (e?.kind === 'failed' ? e.detail : e?.message ?? String(e))
const ASSIGNEE_KEYS = ['code-host-assignee', 'default-assignee']

const CARD_FIELDS = ['title', 'body', 'labels', 'state', 'stateReason', 'closedAt']
export function cardView({ story, dir, host, selection, scopedBoard = selection, scopedItems }) {
  const h = host ?? bindHosts(dir ? { dir } : { from: process.cwd() })
  const ref = h.pm.parseCardRef(story)
  if (!ref || (scopedBoard && ref.inScope === false)) return { error: `not-a-card: ${JSON.stringify(story)} is not a ${h.pmTool} card` }
  const fields = selection ? [...CARD_FIELDS, 'assignees', 'createdAt'] : CARD_FIELDS
  let c
  let boardState = null
  let boardError
  try {
    try {
      c = h.pm.readCard(story, { fields: scopedItems === undefined ? [...fields, 'projectItems'] : fields })
      if (scopedBoard) {
        try {
          const state = scopedItems === undefined ? h.pm.cardState({ id: ref.id, card: c }) : h.pm.cardState({ id: ref.id, card: c, scopedItems })
          boardState = state.boardState
          boardError = state.gap
        } catch (error) {
          boardError = `board-unreadable: ${hostDetail(error)}`
        }
      } else {
        boardState = (c?.projectItems ?? []).map(i => String(i?.status?.name ?? '').trim()).find(Boolean) ?? null
      }
    } catch (error) {
      if (scopedItems !== undefined || error?.kind === 'transient-exhausted') throw error
      if (scopedBoard) boardError = `board-unreadable: ${hostDetail(error)}`
      c = h.pm.readCard(story, { fields })
    }
  } catch (e) {
    return { error: `card-unreadable: ${hostDetail(e)}` }
  }
  const closed = String(c?.state ?? '').toUpperCase() === 'CLOSED'
  return { id: String(story), title: c?.title ?? null, body: c?.body ?? '', labels: (c?.labels ?? []).map(l => String(l?.name ?? l)), state: closed ? 'CLOSED' : 'OPEN', closed, stateReason: c?.stateReason ?? null, closedAt: c?.closedAt ?? null, boardState, ...(boardError && { boardError }), ...(selection ? { assignees: (c?.assignees ?? []).map(one => String(one.login ?? one)), created: c?.createdAt ?? undefined } : {}) }
}

function workflowCardId(host, ref) {
  const found = host.pm.parseCardRef(ref)
  if (!found?.id || found.inScope === false) throw new Error(`card-out-of-scope: ${ref}`)
  return String(found.id)
}

export function workflowCards(host, { root, cards, filter, assignee, idsOnly, listedIds } = {}) {
  // cardView checks listed IDs so an out-of-scope candidate keeps its own error row.
  const requested = cards?.split(',').map(id => ({ id: listedIds === true ? id : workflowCardId(host, id) }))
  const candidates = requested ?? (root === undefined
    ? host.pm.listCards({ labels: filter && filter !== '*' ? filter.split(',').map(label => label.trim()) : undefined })
    : host.pm.childCards({ id: workflowCardId(host, root) }))
  const selected = [...new Set(candidates.map(card => String(card.id)))]
  let scopedItems
  if (idsOnly !== true && listedIds === true && requested && selected.length && typeof host.pm.groupBoardItems === 'function') {
    try {
      scopedItems = host.pm.groupBoardItems({ ids: selected })
    } catch {
      // Preserve single-card reads and their individual errors if the bulk read fails.
    }
  }
  const result = idsOnly === true ? { ids: selected } : {
    cards: selected.map(id => {
      const view = cardView({ story: id, host, selection: true, scopedItems: scopedItems?.get(id) })
      return view.error ? { id, error: view.error } : view
    }),
  }
  return { ...result, ...(assignee === '@me' ? { assignee: host.pm.resolveUser() } : {}) }
}

export function workflowDependencies(host, cards) {
  return cards.split(',').map(ref => {
    const id = workflowCardId(host, ref)
    try {
      const { body } = host.pm.readCard(id)
      const declared = dependencyIds(body, undefined, ref => host.pm.parseCardRef(ref), true)
      const native = host.pm.blockedBy({ id })
      return { id, prerequisites: [...new Set([...declared.ids, ...native])], uncertain: declared.uncertain }
    } catch (error) {
      return { id, prerequisites: [], error: hostDetail(error) }
    }
  })
}

export function prLabelsView({ ref, dir, host }) {
  try {
    const h = host ?? bindHosts(dir ? { dir } : { from: process.cwd() })
    return { labels: h.code.readLabels({ pr: ref }) }
  } catch (error) {
    return { error: hostDetail(error) }
  }
}

const PREREQ_RE = /^\*\*Prerequisite Stories\*\*:[ \t]*(.*)$/
// US-597: the ONE dependency grammar (selection and the live guard both go through prereqState). Supported: the canonical
// field, and line-start `Depends on` / `Blocked by` (optional bullet, bold, colon; ids inline or as following list items).
// Ignored: fenced code, comments, inline code, "none" text, task refs (T-n), any other mention.
const DEP_LINE_RE = /^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?(?:depends on|blocked by)(?:\*\*)?[ \t]*:?[ \t]*(.*)$/i
// A declaration's refs: bare local `#N`, or an issue URL the bound adapter parses; owner/repo#N, foreign URLs are `foreign`.
const declRefs = (text, parse) => {
  const ids = []
  let foreign = false
  const rest = String(text)
    .replace(/\[([^\]]*)\]\((https?:[^)]*)\)/g, (_, t, u) => (parse ? u : t))
    .replace(/https?:\/\/[^\s)>\]]+/g, u => {
      let r
      try {
        r = parse?.(u)
      } catch (error) {
        if (error?.kind !== 'invalid-input') throw error
      }
      if (r?.id && r.inScope !== false) ids.push(String(r.id))
      else foreign = true
      return ' '
    })
    .replace(/[\w.-]+\/[\w.-]+#\d+/g, () => ((foreign = true), ' '))
  for (const m of rest.matchAll(/(?<![\w/])#(\d+)/g)) ids.push(m[1])
  return { ids, foreign }
}
export function dependencyIds(body, self, parse, draft = false) {
  const text = String(body ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1.*$/gm, '')
    .replace(/`[^`\n]*`/g, '')
  const ids = []
  const lines = text.split('\n')
  let uncertain
  lines.forEach((line, i) => {
    const m = DEP_LINE_RE.exec(line) ?? PREREQ_RE.exec(line) ?? (draft ? /^\*\*Story Dependencies\*\*:[ \t]*(.*)$/.exec(line) : null)
    if (!m) return
    const canonical = !DEP_LINE_RE.test(line)
    let rest = m[1]
    if (!rest.trim()) for (let j = i + 1; /^[ \t]*(?:[-*]|\d+\.)[ \t]/.test(lines[j] ?? ''); j++) rest += ` ${lines[j]}`
    const found = declRefs(rest, parse)
    ids.push(...found.ids)
    if (found.foreign) uncertain ??= line.trim()
    else if (!found.ids.length && (canonical ? rest.trim() && !/^\s*(?:none|n\/a|no|nothing)\b/i.test(rest) : !/^\s*(?:none|n\/a|no|nothing|T-\d)\b/i.test(rest))) uncertain ??= line.trim()
  })
  return { ids: [...new Set(ids)].filter(id => id !== String(self)), uncertain }
}
const PARK_LABELS = ['needs-review', 'pr-state:not-approved']
export function prereqState({ story, dir, host }) {
  const closed = reason => ({ story: String(story), blocked: true, prerequisites: [], blockedBy: { id: String(story), reason } })
  let h
  try {
    h = host ?? bindHosts(dir ? { dir } : { from: process.cwd() })
  } catch (e) {
    return closed(`prerequisites unreadable: ${hostDetail(e)}`)
  }
  let body
  try {
    body = h.pm.readCard(story).body
  } catch (e) {
    return closed(`card unreadable: ${hostDetail(e)}`)
  }
  const { ids, uncertain } = dependencyIds(body, story, h.pm.parseCardRef ? ref => h.pm.parseCardRef(ref) : undefined)
  if (uncertain) return closed(`dependency declaration unrecognised: "${uncertain}" — write "Depends on #<id>" or set **Prerequisite Stories**: none`)
  const prerequisites = ids.map(id => {
    try {
      const card = h.pm.readCard(id, { fields: ['state', 'stateReason', 'labels'] })
      if (String(card?.state ?? '').toUpperCase() === 'CLOSED')
        return String(card?.stateReason ?? '').toUpperCase() === 'COMPLETED' ? { id, state: 'merged' } : { id, state: 'closed', reason: `closed not merged (stateReason ${card?.stateReason ?? 'absent'})` }
      const park = (card?.labels ?? []).map(l => String(l?.name ?? l)).find(l => PARK_LABELS.includes(l))
      return park ? { id, state: 'parked', reason: `parked (${park})` } : { id, state: 'open', reason: 'not merged' }
    } catch (e) {
      return { id, state: 'unknown', reason: `state unreadable: ${hostDetail(e)}` }
    }
  })
  const first = prerequisites.find(p => p.state !== 'merged')
  return { story: String(story), blocked: !!first, prerequisites, ...(first ? { blockedBy: { id: first.id, reason: first.reason } } : {}) }
}
export function resolveMaintainer({ dir, maintainer }) {
  if (maintainer && typeof maintainer === 'object' && maintainer.login) return { login: String(maintainer.login), source: maintainer.source ?? 'flag' }
  if (typeof maintainer === 'string' && maintainer.trim()) return { login: maintainer.trim(), source: 'flag' }
  const file = findAdoptionFile(dir)
  if (!file) return { error: 'maintainer-unresolved:way-of-working-not-found' }
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return { error: 'maintainer-unresolved:way-of-working-unreadable' }
  }
  // US-514 T-6 (#514/AC7): read through the SAME CommonMark declaration reader #492's host resolution
  // uses — a fenced or HTML-commented example naming `default-assignee`/`code-host-assignee` is
  // blanked before the regex ever sees it, exactly as it already is for `pm-tool`/`code-host`.
  let src
  try {
    src = declarationText(text)
  } catch (e) {
    return { error: `maintainer-unresolved:${e.kind ?? 'way-of-working-malformed'}` }
  }
  for (const key of ASSIGNEE_KEYS) {
    const m = new RegExp('^\\s*[-*]\\s*`' + key + '`\\s*:\\s*`([^`\\s]+)`', 'm').exec(src)
    if (m) return { login: m[1], source: key }
  }
  return { error: 'maintainer-unresolved:no-assignee-in-adoption' }
}
