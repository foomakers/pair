import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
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

async function open(path = runPath, run = current) {
  history.replaceState(null, '', path)
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href)
    const { pathname } = url
    if (pathname === '/v1/repos') return Response.json({ ...hub, repos: [repo] })
    if (pathname === '/v1/repos/foomakers%2Fpair/overview')
      return Response.json({
        ...hub,
        repo,
        machines: [
          { runnerId, state: 'online', observedAt, source, lastContact: observedAt, protocol: 2 },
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
    if (pathname === runsApi) return Response.json({ runs: [run, parent] })
    if (!pathname.startsWith(runsApi + '/')) return new Response(null, { status: 404 })
    const key = decodeURIComponent(pathname.slice(runsApi.length + 1))
    if (key === runKey)
      return Response.json({ run: url.searchParams.get('instance') === 'inst_first' ? first : run })
    if (key === parent.runKey) return Response.json({ run: parent })
    return new Response(null, { status: 404 })
  })
  await act(async () => {
    render(<Fleet />)
  })
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

const tab = (name: string) => screen.getByRole('tab', { name })
const crumbs = () => within(screen.getByRole('navigation', { name: /breadcrumb/i }))
const param = (name: string) => new URLSearchParams(location.search).get(name)
async function click(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element)
  })
}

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
  fireEvent.click(tab('Workflow'))
  const tree = within(screen.getByRole('tabpanel'))
  fireEvent.click(tree.getByRole('button', { name: /delivery/i }))
  fireEvent.click(tree.getByRole('button', { name: /review/i }))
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
