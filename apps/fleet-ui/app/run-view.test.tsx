import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { RunDetail } from './fleet'
import Fleet from './page'

const repo = 'foomakers/pair'
const observedAt = '2026-12-22T15:00:00.000Z'
const hub = { protocol: 1, source: 'pair-hub', observedAt }
const runnerId = 'rnr_laptop'
const source = 'pair-runner/rnr_laptop'
const runKey = 'rnr_laptop:implement-888'
const runPath = '/run?key=rnr_laptop%3Aimplement-888&repo=foomakers%2Fpair'
const runsApi = '/v1/repos/foomakers%2Fpair/runs'
const step = 'delivery/review'
const current = {
  repo,
  runnerId,
  runId: 'implement-888',
  runKey,
  card: '888',
  workflow: { name: 'implement' },
  instanceId: 'inst_restart',
  instances: ['inst_first', 'inst_restart'],
  observedAt,
  source,
  state: 'running',
  progress: { done: 3, total: 7 },
  workflowProgress: { done: 3, total: 7, loops: [{ step, round: 2, max: 3 }] },
  elapsedMs: null,
  workMs: null,
  measuredTokens: null,
  parentRun: 'plan-716',
  parentKey: 'rnr_office:plan-716',
  steps: [
    {
      step,
      state: 'ok',
      round: 2,
      attempt: 2,
      source,
      observedAt,
      attempts: [
        {
          step,
          round: 1,
          attempt: 1,
          state: 'needs-decision',
          findingCounts: { open: 2, resolved: 0, new: 2 },
        },
        {
          step,
          round: 2,
          attempt: 2,
          state: 'ok',
          findingCounts: { open: 0, resolved: 2, new: 0 },
        },
      ],
    },
  ],
}
const first = {
  ...current,
  instanceId: 'inst_first',
  parentKey: null,
  workflowProgress: null,
  progress: { done: 1, total: 1 },
  state: 'failed',
  steps: [{ step: 'prepare', state: 'failed', source, observedAt, attempts: [] }],
}
const parent = {
  ...first,
  state: 'done',
  parentRun: undefined,
  steps: [],
  runKey: 'rnr_office:plan-716',
  runnerId: 'rnr_office',
  runId: 'plan-716',
  card: '716',
  workflow: { name: 'plan' },
  source: 'pair-runner/rnr_office',
  instances: ['inst_first'],
}

const missing = () => new Response(null, { status: 404 })

function runResponse(url: URL, run: RunDetail, extraRuns: RunDetail[]) {
  const { pathname } = url
  if (pathname === runsApi) return Response.json({ runs: [run, parent, ...extraRuns] })
  if (!pathname.startsWith(runsApi + '/')) return missing()
  const key = decodeURIComponent(pathname.slice(runsApi.length + 1))
  if (key === runKey)
    return Response.json({ run: url.searchParams.get('instance') === 'inst_first' ? first : run })
  if (key === parent.runKey) return Response.json({ run: parent })
  return missing()
}

async function open(
  path = runPath,
  run: RunDetail = current,
  log: (url: URL) => Response = missing,
  {
    grants,
    extraRuns = [],
    historyFails = false,
    overviewFails = false,
    hideMachines = false,
  }: {
    grants?: string[]
    extraRuns?: RunDetail[]
    historyFails?: boolean
    overviewFails?: boolean
    hideMachines?: boolean
  } = {},
) {
  history.replaceState(null, '', path)
  const identity = grants
    ? { mode: 'hosted', login: 'octo', githubId: 42, admin: false }
    : { mode: 'local', login: 'local' }
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href)
    const { pathname } = url
    if (pathname === '/v1/me') return Response.json(identity)
    if (pathname === runsApi && historyFails) return new Response(null, { status: 503 })
    if (pathname.endsWith('/log')) return log(url)
    if (pathname === '/v1/repos')
      return Response.json({ ...hub, repos: [repo], permissions: { [repo]: grants } })
    if (pathname === '/v1/repos/foomakers%2Fpair/overview')
      return overviewFails
        ? missing()
        : Response.json({
            ...hub,
            repo,
            machines: hideMachines
              ? []
              : [
                  {
                    runnerId,
                    state: 'online',
                    observedAt,
                    source,
                    lastContact: observedAt,
                    protocol: 2,
                  },
                ],
            runs: [
              {
                repo,
                runnerId,
                source,
                observedAt,
                runKey,
                runId: run.runId,
                workflow: 'implement',
                state: run.state,
                progress: run.progress,
              },
            ],
            attention: [],
            tokens: [],
          })
    return runResponse(url, run, extraRuns)
  })
  await act(async () => {
    render(<Fleet />)
  })
}

// #889 F-889-01: a transient history failure must not widen the selected run.
it('preserves a historical run filter until history recovers', async () => {
  const path = '/?page=runs&repo=foomakers%2Fpair&run=rnr_office%3Aplan-716'
  await open(path, current, missing, { historyFails: true })
  expect(param('run')).toBe(parent.runKey)
  const savedPath = location.pathname + location.search
  cleanup()
  await open(savedPath)
  expect(param('run')).toBe(parent.runKey)
})

// #889 F-889-01: cached overview has no authoritative historical runs.
it('keeps the historical run selected when the overview falls back to cache', async () => {
  const path = '/?page=runs&repo=foomakers%2Fpair&run=rnr_office%3Aplan-716'
  await open(path)
  cleanup()
  await open(path, current, missing, { overviewFails: true })
  expect(param('run')).toBe(parent.runKey)
})

// #889 F-889-03: a historical runner may no longer advertise this repository.
it('keeps a selected historical machine when it leaves the current machine list', async () => {
  await open('/?page=runs&repo=foomakers%2Fpair&machine=rnr_office', current, missing, {
    hideMachines: true,
  })
  expect(param('machine')).toBe('rnr_office')
})

// #889 F-889-03: an unavailable history cannot disprove a historical machine.
it('keeps a selected historical machine while history is unavailable', async () => {
  await open('/?page=runs&repo=foomakers%2Fpair&machine=rnr_office', current, missing, {
    hideMachines: true,
    historyFails: true,
  })
  expect(param('machine')).toBe('rnr_office')
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const tab = (name: string) => screen.getByRole('tab', { name })
const crumbs = () => within(screen.getByRole('navigation', { name: /breadcrumb/i }))
const param = (name: string) => new URLSearchParams(location.search).get(name)
async function click(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element)
  })
}

function showReview() {
  fireEvent.click(tab('Workflow'))
  const tree = within(screen.getByRole('tabpanel'))
  fireEvent.click(tree.getByRole('button', { name: /delivery/i }))
  fireEvent.click(tree.getByRole('button', { name: /review/i }))
  return tree
}

// #888 AC2, AC5. The second review overlaps a 2s parallel check.
it('#888 keeps handoff, findings, duration and token sources with each attempt', async () => {
  const review = current.steps[0]!
  const run = {
    ...current,
    elapsedMs: 5000,
    workMs: 7000,
    measuredTokens: 230,
    steps: [
      {
        ...review,
        attempts: [
          {
            ...review.attempts[0]!,
            summary: 'Fix the race.',
            durationMs: 2000,
            tokens: {
              read: { source: 'measured', value: 135 },
              cached: { source: 'measured', value: 76 },
              written: { source: 'estimated', value: 42 },
            },
          },
          {
            ...review.attempts[1]!,
            summary: 'Ready for merge.',
            durationMs: 3000,
            tokens: {
              read: { source: 'estimated', value: 207 },
              cached: { source: 'unknown', value: null },
              written: { source: 'measured', value: 19 },
            },
          },
        ],
      },
      {
        step: 'check',
        state: 'ok',
        source,
        observedAt,
        attempts: [{ attempt: 1, state: 'ok', durationMs: 2000 }],
      },
    ],
  }
  await open(runPath, run)
  const tree = showReview()
  const main = screen.getByRole('main')
  expect(main).toHaveTextContent(/elapsed\D*5\s*s/i)
  expect(main).toHaveTextContent(/work\D*7\s*s/i)
  const one = tree.getByText(/^Round 1/i).closest('li')
  const two = tree.getByText(/^Round 2/i).closest('li')
  expect(one).toHaveTextContent(/needs.decision.*2 open/i)
  expect(one).toHaveTextContent('Fix the race.')
  expect(one).toHaveTextContent(/2\s*s/i)
  expect(one).toHaveTextContent(/fresh input\D*135\W*measured/i)
  expect(one).toHaveTextContent(/cache\D*76\W*measured/i)
  expect(one).toHaveTextContent(/output\D*42\W*estimated/i)
  expect(two).toHaveTextContent(/(ok|completed).*2 resolved/i)
  expect(two).toHaveTextContent('Ready for merge.')
  expect(two).toHaveTextContent(/3\s*s/i)
  expect(two).toHaveTextContent(/fresh input\D*207\W*estimated/i)
  expect(two).toHaveTextContent(/cache\D*unknown/i)
  expect(two).toHaveTextContent(/output\D*19\W*measured/i)
  expect(main).toHaveTextContent(/measured tokens\s*230/i)
})

// #888 AC3. The runner observed both rounds but sent no telemetry.
it('#888 reports missing timing and tokens without inventing zeros', async () => {
  await open()
  const main = screen.getByRole('main')
  expect(main).toHaveTextContent(/timing unavailable/i)
  const row = showReview()
    .getByText(/^Round 2/i)
    .closest('li')
  expect(row).toHaveTextContent(/timing unavailable/i)
  expect(row).toHaveTextContent(/tokens?\D*unknown/i)
  expect(main).not.toHaveTextContent(/\b0\s*(ms|s|tokens?)\b/i)
  expect(main).toHaveTextContent(/measured tokens\s*unknown/i)
})

it('#888 shows an explicitly measured zero in the run summary', async () => {
  await open(runPath, { ...current, measuredTokens: 0 })
  expect(screen.getByRole('main')).toHaveTextContent(/measured tokens\s*0/i)
})

it('#893 AC1 keeps progress and findings visible with view alone, without logs or actions', async () => {
  await open(runPath, current, missing, { grants: ['view'] })
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', '3 of 7')
  for (const name of ['Chat', 'Commands']) {
    const tab = screen.queryByRole('tab', { name })
    if (tab) {
      fireEvent.click(tab)
      expect(within(screen.getByRole('tabpanel')).queryByRole('button')).toBeNull()
    }
  }
  const tree = showReview()
  expect(tree.getByText(/2 open/i)).toBeVisible()
  expect(tree.queryByRole('button', { name: /log|transcript/i })).toBeNull()
})

it('#893 AC1 removes an open transcript when the next poll reports only view', async () => {
  vi.useFakeTimers()
  const grants = ['view', 'transcript']
  const log = () =>
    Response.json({ status: 'available', runnerId, acquiredAt: observedAt, text: 'Private log' })
  await open(runPath, current, log, { grants })
  await click(showReview().getAllByRole('button', { name: /log/i })[0]!)
  expect(screen.getByText('Private log')).toBeVisible()
  grants.pop()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000)
  })
  expect(screen.queryByText('Private log')).toBeNull()
  expect(screen.getByRole('progressbar')).toBeVisible()
})

// #888 AC2. The hub returns redacted log text for a single execution on demand.
it('#888 scopes log text to the selected execution and clears it on restart', async () => {
  const text = '<img src=x onerror="alert(1)">'
  const log = vi.fn((url: URL) =>
    Response.json({
      status: 'available',
      runnerId,
      acquiredAt: observedAt,
      text: url.searchParams.get('round') === '1' ? text : 'Second log',
    }),
  )
  await open(runPath, current, log)
  const tree = showReview()
  expect(log).not.toHaveBeenCalled()
  const [one, two] = tree.getAllByRole('button', { name: /log/i })
  await click(one!)
  const request = log.mock.calls[0]![0]
  expect(request.pathname).toBe('/v1/runs/rnr_laptop%3Aimplement-888/steps/delivery%2Freview/log')
  expect(Object.fromEntries(request.searchParams)).toMatchObject({
    repo,
    instance: 'inst_restart',
    attempt: '1',
    round: '1',
  })
  expect(tree.getByText(text)).toBeVisible()
  expect(tree.queryByRole('img')).toBeNull()
  await click(two!)
  expect(tree.getByText('Second log').closest('li')).not.toHaveTextContent(text)
  await act(async () => {
    fireEvent.change(screen.getByRole('combobox', { name: /instance/i }), {
      target: { value: 'inst_first' },
    })
  })
  expect(screen.queryByText(text)).toBeNull()
  expect(screen.queryByText('Second log')).toBeNull()
})

it.each(['offline', 'no-transcript', 'engine-unsupported'])(
  '#888 disables only the affected log and explains %s',
  async reason => {
    await open(runPath, current, () => Response.json({ status: 'unavailable', reason }))
    const tree = showReview()
    await click(tree.getAllByRole('button', { name: /log/i })[1]!)
    const [one, two] = tree.getAllByRole('button', { name: /log/i })
    expect(one).toBeEnabled()
    expect(two).toBeDisabled()
    expect(two!.closest('li')).toHaveTextContent(new RegExp(reason.replace('-', '[- ]'), 'i'))
  },
)

// #888 T-3 business rule. Keep first-increment runs read-only.
it('#888 shows the disabled composer and command actions with their release label', async () => {
  await open()
  fireEvent.click(tab('Chat'))
  const chat = screen.getByRole('tabpanel')
  expect(chat).toHaveTextContent(/second increment/i)
  expect(within(chat).getByRole('textbox')).toBeDisabled()
  expect(within(chat).getByRole('button', { name: /send/i })).toBeDisabled()
  fireEvent.click(tab('Commands'))
  const commands = screen.getByRole('tabpanel')
  expect(commands).toHaveTextContent(/second increment/i)
  for (const action of within(commands).getAllByRole('button')) expect(action).toBeDisabled()
})

// #888 AC1, AC7 and T-2 keyboard interaction through @pair/brand.
it('#888 opens a nested step inline with engine progress and distinct round outcomes', async () => {
  await open()
  expect(tab('Activity')).toHaveAttribute('aria-selected', 'true')
  expect(tab('Chat')).toBeVisible()
  expect(tab('Commands')).toBeVisible()
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', '3 of 7')
  fireEvent.click(tab('Workflow'))
  const tree = within(screen.getByRole('tabpanel'))
  const branch = tree.getByRole('button', { name: /delivery/i })
  fireEvent.keyDown(branch, { key: 'ArrowRight' })
  const review = tree.getByRole('button', { name: /review/i })
  fireEvent.keyDown(review, { key: 'ArrowRight' })
  expect(review).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('tabpanel')).toHaveTextContent(
    /round 1.*needs.decision.*2 open.*round 2\s*(\/|of)\s*3.*(ok|completed).*2 resolved/i,
  )
  expect(crumbs().getByText(/review/i)).toBeVisible()
  fireEvent.keyDown(review, { key: 'ArrowLeft' })
  expect(review).toHaveAttribute('aria-expanded', 'false')
})

// #888 AC6, AC4 and edge case. A v1 fallback count is not engine progress.
it('#888 switches history without borrowing progress or a parent link from another instance', async () => {
  await open()
  const selector = screen.getByRole('combobox', { name: /instance|history/i })
  expect(selector).toHaveValue('inst_restart')
  await act(async () => {
    fireEvent.change(selector, { target: { value: 'inst_first' } })
  })
  fireEvent.click(tab('Workflow'))
  expect(screen.getByRole('tabpanel')).toHaveTextContent(/prepare/i)
  expect(screen.getByRole('tabpanel')).not.toHaveTextContent(/review/i)
  expect(screen.queryByRole('progressbar')).toBeNull()
  expect(screen.getByRole('main')).not.toHaveTextContent('%')
  expect(crumbs().queryByRole('link', { name: /plan-716/i })).toBeNull()
})

// #888 AC4, AC7. Child and parent run on different machines.
it('#888 keeps the filtered origin and position through a step and its fan-out parent', async () => {
  const scroll = vi.fn()
  vi.stubGlobal('scrollTo', scroll)
  vi.stubGlobal('scrollY', 420)
  await open(
    '/?page=runs&repo=foomakers%2Fpair&machine=rnr_laptop&period=week&run=rnr_laptop%3Aimplement-888',
  )
  await click(screen.getByText('implement-888'))
  expect(location.pathname).toBe('/run')
  expect(param('key')).toBe(runKey)
  vi.stubGlobal('scrollY', 0)
  showReview()
  await click(crumbs().getByRole('link', { name: /plan-716/i }))
  expect(param('key')).toBe(parent.runKey)
  expect(screen.getByRole('main')).toHaveTextContent('rnr_office')
  await click(crumbs().getByText('Runs'))
  expect(location.pathname).toBe('/')
  expect(param('machine')).toBe(runnerId)
  expect(param('repo')).toBe(repo)
  expect(param('run')).toBe(runKey)
  expect(param('period')).toBe('week')
  expect(screen.getByText('implement-888')).toBeVisible()
  expect(scroll).toHaveBeenLastCalledWith(0, 420)
})

// #888 T-2. Completed runs do not appear in the hub's active overview.
it('#888 opens a completed run from Runs', async () => {
  await open('/?page=runs&repo=foomakers%2Fpair')
  await click(screen.getByText('plan-716'))
  expect(param('key')).toBe(parent.runKey)
  expect(tab('Activity')).toBeVisible()
})

// #889 AC1–4. The active execution appears in both overview and history.
const measured = { ...current, tokens: { measured: 120, estimated: 12, unknown: 1 } }
const reviewRun = {
  ...first,
  state: 'done',
  runKey: 'rnr_laptop:review-889',
  runId: 'review-889',
  card: '889',
  workflow: { name: 'review' },
  tokens: { measured: 33, estimated: 5, unknown: 0 },
}
const totals = () => screen.getByRole('region', { name: /totals|summary/i })
const group = () => screen.getByRole('combobox', { name: /group by/i })
const selectGroup = (name: RegExp) => screen.getByRole('checkbox', { name })
function choose(select: HTMLElement, name: RegExp) {
  const option = within(select).getByRole('option', { name }) as HTMLOptionElement
  fireEvent.change(select, { target: { value: option.value } })
}

it('#889 redistributes runs once and totals only the two selected workflows', async () => {
  await open('/?page=runs', measured, missing, { extraRuns: [reviewRun] })
  choose(group(), /repo/i)
  expect(selectGroup(/foomakers\/pair/)).not.toBeChecked()
  choose(group(), /machine/i)
  expect(selectGroup(/rnr_office/)).toBeVisible()
  expect(selectGroup(/rnr_laptop/)).toBeVisible()
  for (const run of [current, parent, reviewRun]) expect(screen.getByText(run.runId)).toBeVisible()
  expect(totals()).toHaveTextContent(/5\s*\/\s*9/)
  choose(group(), /workflow/i)
  fireEvent.click(selectGroup(/implement/i))
  fireEvent.click(selectGroup(/review/i))
  expect(totals()).toHaveTextContent(/4\s*\/\s*8/)
  expect(totals()).toHaveTextContent(/153 measured.*17 estimated.*1 (unknown|missing)/i)
})

it('#889 restores the scoped selection and filters after opening a run', async () => {
  vi.stubGlobal('scrollTo', vi.fn())
  await open('/?page=runs&repo=foomakers%2Fpair&machine=rnr_laptop', measured, missing, {
    extraRuns: [reviewRun],
  })
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '888' } })
  choose(screen.getByRole('combobox', { name: /state|status/i }), /running/i)
  choose(group(), /state|status/i)
  fireEvent.click(selectGroup(/running/i))
  await click(screen.getByText(current.runId))
  await click(crumbs().getByText('Runs'))
  expect(param('machine')).toBe(runnerId)
  expect(param('repo')).toBe(repo)
  expect(screen.getByRole('searchbox')).toHaveValue('888')
  expect(screen.getByRole('combobox', { name: /state|status/i })).toHaveDisplayValue(/running/i)
  expect(group()).toHaveDisplayValue(/state|status/i)
  expect(selectGroup(/running/i)).toBeChecked()
  expect(screen.getByText(current.runId)).toBeVisible()
  expect(screen.queryByText(reviewRun.runId)).toBeNull()
  expect(totals()).toHaveTextContent(/3\s*\/\s*7/)
  expect(totals()).toHaveTextContent(/120 measured/i)
})

it('#889 clears an empty search without broadening repository scope', async () => {
  await open('/?page=runs&repo=foomakers%2Fpair')
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'no-such-run' } })
  expect(totals()).toHaveTextContent(/0 runs/i)
  fireEvent.click(screen.getByRole('button', { name: /clear filters/i }))
  expect(param('repo')).toBe(repo)
  expect(totals()).toHaveTextContent(/2 runs/i)
})

// #888 T-2 rendering requirement for trees over 200 nodes.
it('#888 defers offscreen rendering for large workflows', async () => {
  const steps = Array.from({ length: 201 }, (_, index) => ({
    ...current.steps[0]!,
    step: 'check-' + index,
    attempts: [],
  }))
  await open(runPath, { ...current, steps })
  fireEvent.click(tab('Workflow'))
  const last = within(screen.getByRole('tabpanel')).getByText(/check-200/)
  const row = last.closest('[style*="content-visibility"]')
  expect(row).toHaveStyle('content-visibility: auto')
  expect(row).not.toHaveTextContent('check-0')
})
