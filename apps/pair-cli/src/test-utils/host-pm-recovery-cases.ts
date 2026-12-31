import { expect } from 'vitest'
import repairRows from '../commands/run/fixtures/host-pm-recovery-repair.json'

// #601 AC1/AC4 case table, shared by the module lane (fake transport) and the integration lane (real sh/curl fixture).
export const scripts = 'packages/knowledge-hub/dataset/.skills/capability/workflow/scripts'
export type Host = 'azure-devops' | 'linear'
export type Reply = {
  stdout: string
  stderr: string
  code: number
  headers?: Record<string, string>
}
export type Case = {
  id: string
  host: Host
  operation: string
  replies: Reply[]
  attempts: number
  delays: number[]
  value?: unknown
  kind?: string
  quota?: { resetAt: number; replaySafe: boolean }
  elapsedPerCall?: number
  oversleep?: boolean
  native?: boolean
  requireHeader?: boolean
  expectedTimeouts?: number[]
  expectedElapsed?: number
}
export const hosts: Host[] = ['azure-devops', 'linear']
export const sha = 'a'.repeat(40)
const issue = {
  id: 'uuid-601',
  identifier: 'ENG-601',
  description: 'fixture body',
  title: 'fixture',
  url: 'https://linear.app/fixture/issue/ENG-601',
  team: { id: 'team', key: 'ENG' },
  state: { name: 'Ready', type: 'unstarted' },
  labels: { nodes: [] },
}
const wi = {
  id: 601,
  fields: {
    'System.Description': 'fixture body',
    'System.Title': 'fixture',
    'System.State': 'Ready',
  },
  url: 'https://dev.azure.com/fixture/project/_apis/wit/workItems/601',
}
const ok = (stdout: string): Reply => ({ stdout, stderr: '', code: 0 })
const json = (value: unknown) => ok(JSON.stringify(value))
const gql = (data: unknown, status = 200) => ok(`${JSON.stringify({ data })}\n${status}`)
const transport = (stderr: string): Reply => ({ stdout: '', stderr, code: 1 })
const http = (host: Host, status: number): Reply =>
  host === 'linear' ? ok(`{}\n${status}`) : transport(`HTTP ${status}`)
const good = (host: Host) => (host === 'linear' ? gql({ issue }) : json(wi))
const limited = ok('{"errors":[{"message":"limited","extensions":{"code":"RATELIMITED"}}]}\n200')
export const cases: Case[] = []
function add(host: Host, id: string, replies: Reply[], expected: Partial<Case> = {}) {
  cases.push({
    host,
    id: `${host}-${id}`,
    operation: 'readCard',
    replies,
    attempts: 1,
    delays: [],
    ...expected,
  })
}
for (const host of hosts) {
  add(host, 'success', [good(host)], { value: { body: 'fixture body' } })
  for (const status of [429, 500, 503, 599]) {
    add(host, `http-${status}-recover`, [http(host, status), good(host)], {
      attempts: 2,
      delays: [1000],
      value: { body: 'fixture body' },
    })
    add(host, `http-${status}-exhaust`, [http(host, status)], {
      attempts: 4,
      delays: [1000, 2000, 4000],
      kind: 'transient-exhausted',
    })
  }
  for (const diagnostic of ['ECONNRESET', 'EAI_AGAIN', 'ETIMEDOUT']) {
    add(host, `${diagnostic}-recover`, [transport(diagnostic), good(host)], {
      attempts: 2,
      delays: [1000],
      value: { body: 'fixture body' },
    })
  }
  for (const status of [400, 401, 403, 404, 422])
    add(host, `permanent-${status}`, [http(host, status), good(host)], { kind: 'failed' })
  add(host, 'unknown', [transport('unrecognized failure'), good(host)], { kind: 'failed' })
  add(host, 'transient-then-permanent', [http(host, 503), http(host, 403), good(host)], {
    attempts: 2,
    delays: [1000],
    kind: 'failed',
  })
  add(
    host,
    'retry-after-fits',
    [
      host === 'linear'
        ? { ...http(host, 503), headers: { 'Retry-After': '2' } }
        : transport('HTTP 503 Retry-After: 2'),
      good(host),
    ],
    {
      attempts: 2,
      delays: [2000],
      value: { body: 'fixture body' },
      native: host === 'linear',
      requireHeader: host === 'linear',
    },
  )
  add(host, 'retry-after-exceeds', [transport('HTTP 503 Retry-After: 31'), good(host)], {
    kind: 'transient-exhausted',
  })
  add(host, 'elapsed-budget', [transport('HTTP 503'), good(host)], {
    kind: 'transient-exhausted',
    elapsedPerCall: 29_500,
  })
  add(host, 'late-wake', [transport('HTTP 503'), good(host)], {
    kind: 'transient-exhausted',
    delays: [1000],
    oversleep: true,
  })
  for (const failure of ['reset', 'http-503', 'http-429']) {
    const response =
      failure === 'reset' ? transport('ECONNRESET') : http(host, Number(failure.slice(5)))
    add(host, `update-${failure}`, [response, good(host)], {
      operation: 'updateCard',
      kind: 'transient-exhausted',
    })
  }
  add(host, 'malformed-success', [ok(host === 'linear' ? 'not json\n200' : 'not json')], {
    kind: 'invalid-json',
  })
}
add('linear', 'raw-http-503', [ok('upstream unavailable\n503'), good('linear')], {
  attempts: 2,
  delays: [1000],
  value: { body: 'fixture body' },
})
add('linear', 'graphql-limit-recover', [limited, good('linear')], {
  attempts: 2,
  delays: [1000],
  value: { body: 'fixture body' },
})
add('linear', 'graphql-limit-exhaust', [limited], {
  attempts: 4,
  delays: [1000, 2000, 4000],
  kind: 'transient-exhausted',
})
add('linear', 'graphql-permanent', [ok('{"errors":[{"message":"invalid query"}]}\n200')], {
  kind: 'failed',
})
add('linear', 'update-graphql-limit', [limited], {
  operation: 'updateCard',
  kind: 'transient-exhausted',
})

// All distinct Azure command/HTTP intent grammars; GraphQL query vs mutation uses HTTP POST.
const boundaryReads = [
  {
    host: 'azure-devops' as Host,
    operation: 'listCards',
    reply: json([{ id: 601 }]),
    value: [{ id: '601' }],
  },
  {
    host: 'azure-devops' as Host,
    operation: 'prHead',
    reply: json({ lastMergeSourceCommit: { commitId: sha } }),
    value: sha,
  },
  { host: 'azure-devops' as Host, operation: 'linkedPr', reply: json([]), value: 'none' },
  {
    host: 'azure-devops' as Host,
    operation: 'readLabels',
    reply: json({ value: [{ name: 'risk:red' }] }),
    value: ['risk:red'],
  },
  {
    host: 'azure-devops' as Host,
    operation: 'deleteBranchAbsent',
    reply: json([]),
    value: { deleted: false, gone: true },
  },
  {
    host: 'linear' as Host,
    operation: 'listCards',
    reply: gql({ issues: { nodes: [], pageInfo: { hasNextPage: false } } }),
    value: [],
  },
  {
    host: 'linear' as Host,
    operation: 'findCards',
    reply: gql({ issues: { nodes: [] } }),
    value: [],
  },
]
for (const row of boundaryReads)
  add(row.host, `intent-${row.operation}`, [http(row.host, 503), row.reply], {
    operation: row.operation,
    attempts: 2,
    delays: [1000],
    value: row.value,
  })
for (const operation of ['createCard', 'merge', 'mergePinned'])
  add('azure-devops', `intent-${operation}`, [transport('ECONNRESET')], {
    operation,
    kind: 'transient-exhausted',
  })
add(
  'linear',
  'intent-createCard',
  [gql({ teams: { nodes: [{ id: 'team' }] } }), transport('ECONNRESET')],
  { operation: 'createCard', attempts: 2, kind: 'transient-exhausted' },
)
for (const method of ['POST', 'DELETE'])
  add(
    'azure-devops',
    `intent-${method}`,
    [
      json({ value: method === 'POST' ? [] : [{ name: 'pr-state:not-approved' }] }),
      transport('ECONNRESET'),
    ],
    {
      operation: 'setPrState',
      attempts: 2,
      value: {
        applied: 'pr-state:ready-to-merge',
        removed: [],
        confirmed: false,
        error: expect.stringContaining('host-transient:'),
      },
    },
  )
add(
  'azure-devops',
  'intent-deleteBranch',
  [json([{ name: 'refs/heads/fixture', objectId: sha }]), transport('ECONNRESET')],
  { operation: 'deleteBranch', attempts: 2, kind: 'transient-exhausted' },
)
for (const host of hosts)
  add(
    host,
    'update-success',
    [host === 'linear' ? gql({ issueUpdate: { success: true } }) : json(wi)],
    { operation: 'updateCard', value: { id: host === 'linear' ? 'ENG-601' : '601' } },
  )

export const marker = '<!-- pair:601-r0-3 -->'
for (const state of ['confirmed', 'absent', 'ambiguous', 'mismatch']) {
  const full = `${marker}\ntext`
  const hit = {
    id: 'comment-1',
    url: 'https://linear.app/comment/1',
    body: state === 'mismatch' ? `${marker}\nother` : full,
  }
  const nodes =
    state === 'absent' ? [] : state === 'ambiguous' ? [hit, { ...hit, id: 'comment-2' }] : [hit]
  add(
    'linear',
    `comment-${state}`,
    [
      gql({ issue: { ...issue, comments: { nodes: [] } } }),
      gql({ issue }),
      http('linear', 503),
      gql({ issue: { ...issue, comments: { nodes } } }),
    ],
    {
      operation: 'commentOnCard',
      attempts: 4,
      ...(state === 'confirmed'
        ? { value: { action: 'created', id: hit.id, url: hit.url, marker } }
        : { kind: 'transient-exhausted' }),
    },
  )
}

// Query prerequisites, page boundaries and reconciliation reads retain read intent.
add(
  'linear',
  'create-prerequisite-recover',
  [
    http('linear', 503),
    gql({ teams: { nodes: [{ id: 'team' }] } }),
    gql({
      issueCreate: {
        success: true,
        issue: { identifier: 'ENG-602', url: 'https://linear.app/issue/ENG-602' },
      },
    }),
  ],
  {
    operation: 'createCard',
    attempts: 3,
    delays: [1000],
    value: { number: 'ENG-602', url: 'https://linear.app/issue/ENG-602' },
  },
)
add(
  'linear',
  'pagination-recover',
  [
    gql({
      issues: {
        nodes: [{ identifier: 'ENG-601', description: '## Story Statement' }],
        pageInfo: { hasNextPage: true, endCursor: 'page1' },
      },
    }),
    http('linear', 503),
    gql({
      issues: {
        nodes: [{ identifier: 'ENG-602', description: '## Story Statement' }],
        pageInfo: { hasNextPage: false },
      },
    }),
  ],
  {
    operation: 'listCards',
    attempts: 3,
    delays: [1000],
    value: [{ id: 'ENG-601' }, { id: 'ENG-602' }],
  },
)
add(
  'linear',
  'comment-readback-recover',
  [
    gql({ issue: { ...issue, comments: { nodes: [] } } }),
    gql({ issue }),
    http('linear', 503),
    http('linear', 503),
    gql({
      issue: {
        ...issue,
        comments: {
          nodes: [
            { id: 'comment-1', url: 'https://linear.app/comment/1', body: `${marker}\ntext` },
          ],
        },
      },
    }),
  ],
  {
    operation: 'commentOnCard',
    attempts: 5,
    delays: [1000],
    value: { action: 'created', id: 'comment-1', url: 'https://linear.app/comment/1', marker },
  },
)
add('azure-devops', 'intent-findCards', [http('azure-devops', 503), json([])], {
  operation: 'findCards',
  attempts: 2,
  delays: [1000],
  value: [],
})
add('azure-devops', 'intent-listComments', [http('azure-devops', 503), json({ value: [] })], {
  operation: 'listComments',
  attempts: 2,
  delays: [1000],
  value: [],
})

// Repair of verifier counterexamples: #601 AC1 aggregate budget and AC4 unsafe replay.
cases.push(...(repairRows as Case[]))

const nativeIds = [
  'success',
  'http-503-recover',
  'http-503-exhaust',
  'update-reset',
  'permanent-403',
]
export const isReal = (row: Case) =>
  !!row.native || nativeIds.some(id => row.id === `${row.host}-${id}`)

type Adapter = Record<string, (...args: unknown[]) => unknown>
export function call(adapter: Adapter, row: Case) {
  const id = row.host === 'linear' ? 'ENG-601' : '601'
  if (row.operation === 'readCard') return adapter['readCard']!(id)
  if (row.operation === 'deleteBranchAbsent')
    return adapter['deleteBranch']!({ branch: 'fixture', repo: 'project/repo' })
  if (row.operation === 'mergePinned')
    return adapter['merge']!({ pr: 682, repo: 'project/repo', headSha: sha })
  return adapter[row.operation]!({
    id,
    body: 'text',
    title: 'title',
    repo: 'project/repo',
    pr: 682,
    label: 'pr-state:ready-to-merge',
    branch: 'fixture',
    marker,
    search: 'fixture',
  })
}
