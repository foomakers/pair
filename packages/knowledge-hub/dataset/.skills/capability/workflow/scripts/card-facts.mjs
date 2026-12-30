import { readFileSync } from 'node:fs'
import { bindHosts, declarationText, findAdoptionFile } from './host/index.mjs'

const hostDetail = e => (e?.kind === 'failed' ? e.detail : e?.message ?? String(e))
const ASSIGNEE_KEYS = ['code-host-assignee', 'default-assignee']

const CARD_FIELDS = ['title', 'body', 'labels', 'state', 'stateReason', 'closedAt']
export function cardView({ story, dir, host, selection, scopedBoard = selection, factoryFacts, card, scopedItems }) {
  const h = host ?? bindHosts(dir ? { dir } : { from: process.cwd() })
  const ref = h.pm.parseCardRef(story)
  if (!ref || (scopedBoard && ref.inScope === false)) return { error: `not-a-card: ${JSON.stringify(story)} is not a ${h.pmTool} card` }
  const includeType = factoryFacts?.has('type')
  const includeBoard = factoryFacts === undefined || factoryFacts.has('status')
  const fields = [...CARD_FIELDS, ...(selection ? ['assignees', 'createdAt'] : []), ...(includeType ? ['cardType'] : [])]
  let c = card
  let boardState = null
  let boardError
  try {
    if (!c && includeBoard) {
      try {
        c = h.pm.readCard(story, { fields: scopedItems === undefined ? [...fields, 'projectItems'] : fields })
      } catch (error) {
        if (scopedItems !== undefined || error?.kind === 'transient-exhausted') throw error
        if (scopedBoard) boardError = `board-unreadable: ${hostDetail(error)}`
      }
    }
    c ??= h.pm.readCard(story, { fields })
  } catch (e) {
    return { error: `card-unreadable: ${hostDetail(e)}` }
  }
  const closed = String(c?.state ?? '').toUpperCase() === 'CLOSED'
  // A factory never selects a closed card.
  if (includeBoard && !boardError && !(factoryFacts && closed)) {
    try {
      if (scopedBoard) {
        const state = scopedItems === undefined ? h.pm.cardState({ id: ref.id, card: c }) : h.pm.cardState({ id: ref.id, card: c, scopedItems })
        boardState = state.boardState
        boardError = state.gap
      } else {
        boardState = (c?.projectItems ?? []).map(i => String(i?.status?.name ?? '').trim()).find(Boolean) ?? null
      }
    } catch (error) {
      boardError = `board-unreadable: ${hostDetail(error)}`
    }
  }
  const labels = Array.isArray(c?.labels) ? c.labels : undefined
  const assignees = Array.isArray(c?.assignees) ? c.assignees : undefined
  const cardType = includeType && c?.cardType
  const factErrors = {}
  if (factoryFacts) {
    if (includeType && !cardType) factErrors.type = 'card type unreadable'
    if (includeBoard && boardError) factErrors.status = boardError
    if (!labels) factErrors.labels = 'card labels unreadable'
    if (!assignees) factErrors.assignee = 'card assignees unreadable'
    if (factoryFacts.has('dependenciesClosed') && c?.body === undefined) factErrors.dependenciesClosed = 'card body unreadable'
  }
  return {
    id: String(story), title: c?.title ?? null, body: c?.body ?? '', labels: (labels ?? []).map(l => String(l?.name ?? l)),
    state: closed ? 'CLOSED' : 'OPEN', closed, stateReason: c?.stateReason ?? null, closedAt: c?.closedAt ?? null, boardState,
    ...(boardError && { boardError }), ...(cardType && { cardType }),
    ...(Object.keys(factErrors).length > 0 && { factErrors }),
    ...(selection && { assignees: (assignees ?? []).map(one => String(one?.login ?? one)), created: c?.createdAt ?? undefined }),
  }
}

function workflowCardId(host, ref) {
  const found = host.pm.parseCardRef(ref)
  if (!found?.id || found.inScope === false) throw new Error(`card-out-of-scope: ${ref}`)
  return String(found.id)
}

function cardAncestors(pm, id, parents) {
  const seen = new Set([id])
  const result = []
  let current = id
  for (;;) {
    if (!parents.has(current)) parents.set(current, pm.parentCard({ id: current }))
    const parent = parents.get(current)
    if (parent === null) return result
    if (!parent?.id) throw new Error(`parent identity unreadable for card ${current}`)
    if (seen.has(parent.id)) throw new Error(`cycle in ancestors at card ${parent.id}`)
    result.push(parent)
    seen.add(parent.id)
    current = parent.id
  }
}

function dependenciesClosed(host, view, states) {
  const declared = dependencyIds(view.body, view.id, ref => host.pm.parseCardRef(ref), true)
  if (declared.uncertain) throw new Error(`dependency declaration unreadable: ${declared.uncertain}`)
  const ids = new Set(declared.ids)
  for (const native of host.pm.blockedBy({ id: view.id, withState: true })) {
    const id = native.id ?? String(native)
    ids.add(id)
    if (native.state != null) states.set(id, native.state)
  }
  let allClosed = true
  for (const ref of ids) {
    if (!states.has(ref)) states.set(ref, host.pm.readCard(workflowCardId(host, ref), { fields: ['state'] }).state)
    const state = String(states.get(ref)).toUpperCase()
    if (state !== 'CLOSED' && state !== 'OPEN') throw new Error(`dependency state unreadable for card ${ref}`)
    if (state === 'OPEN') allClosed = false
  }
  return allClosed
}

export function workflowCards(host, { root, cards, filter, assignee, factoryFacts, idsOnly, listedIds, listedCards } = {}) {
  const needed = factoryFacts === undefined ? undefined : new Set(factoryFacts)
  const inventory = new Map(listedCards)
  const requested = cards?.split(',').map(ref => {
    const id = listedIds === true ? ref : workflowCardId(host, ref)
    return { id, card: inventory.get(id) }
  })
  const candidates = requested ?? (root === undefined
    ? host.pm.listCards({ labels: filter && filter !== '*' ? filter.split(',').map(label => label.trim()) : undefined, ...(factoryFacts !== undefined && { factoryFacts }) })
    : host.pm.childCards({ id: workflowCardId(host, root) }))
  const selected = new Map(candidates.map(({ id, card }) => [String(id), card]))
  if (idsOnly === true) {
    const listedCards = needed === undefined ? [] : [...selected].filter(([, card]) => card != null)
    return { ids: [...selected.keys()], ...(listedCards.length > 0 && { listedCards }), ...(assignee === '@me' ? { assignee: host.pm.resolveUser() } : {}) }
  }
  let scopedItems
  if ((needed === undefined || needed.has('status')) && listedIds === true && requested && selected.size && typeof host.pm.groupBoardItems === 'function') {
    try { scopedItems = host.pm.groupBoardItems({ ids: [...selected.keys()] }) } catch { /* Fall back to individual reads. */ }
  }
  const states = new Map(candidates.flatMap(({ id, card }) => card?.state == null ? [] : [[String(id), card.state]]))
  const parents = new Map()
  const facts = [...selected].map(([id, card]) => {
    const view = cardView({ story: id, host, selection: true, factoryFacts: needed, card, scopedItems: scopedItems?.get(id) })
    if (view.error) return { id, error: view.error }
    if (factoryFacts === undefined || view.closed) return view // a factory never selects a closed card
    const factErrors = view.factErrors ?? {}
    if (needed.has('ancestors') && host.pm.initiativeGap) factErrors.initiative = host.pm.initiativeGap
    for (const [fact, read] of [
      ['ancestors', () => cardAncestors(host.pm, id, parents)],
      ['dependenciesClosed', () => dependenciesClosed(host, view, states)],
    ]) {
      if (!needed.has(fact) || factErrors[fact]) continue
      try {
        view[fact] = read()
      } catch (error) {
        factErrors[fact] = hostDetail(error)
      }
    }
    return Object.keys(factErrors).length ? { ...view, factErrors } : view
  })
  return { cards: facts, ...(assignee === '@me' ? { assignee: host.pm.resolveUser() } : {}) }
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
