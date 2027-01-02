import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Fleet from './page'

const pair = 'foomakers/pair'
const docs = 'foomakers/docs'
const observedAt = '2026-12-22T15:00:00.000Z'
const hub = { protocol: 1, source: 'pair-hub', observedAt }

function overview(repo: string) {
  const runnerId = repo === pair ? 'rnr_laptop' : 'rnr_office'
  const source = `pair-runner/${runnerId}`
  const runId = 'implement-888'
  return {
    ...hub,
    repo,
    machines: [
      {
        runnerId,
        state: 'online',
        lastContact: observedAt,
        observedAt,
        source,
        protocol: 2,
        slots: 2,
        engines: ['codex'],
        cliVersion: '0.6.0',
      },
    ],
    runs: [
      {
        repo,
        runnerId,
        runId,
        runKey: `${runnerId}:${runId}`,
        card: '888',
        workflow: 'implement',
        state: 'running',
        progress: { done: 1, total: 2 },
        startedAt: observedAt,
        observedAt,
        source,
      },
    ],
    attention: [],
    tokens: [],
  }
}

function serve(protocol = 1) {
  const requests: string[] = []
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href)
    requests.push(url.pathname + url.search)
    if (url.pathname === '/v1/repos') return Response.json({ ...hub, repos: [pair, docs] })
    const repo = [pair, docs].find(
      r => url.pathname === `/v1/repos/${encodeURIComponent(r)}/overview`,
    )
    if (!repo || !['day', 'week'].includes(url.searchParams.get('period') ?? '')) {
      return new Response(null, { status: 400 })
    }
    return Response.json({ ...overview(repo), protocol })
  })
  return requests
}

async function openFleet(query = '') {
  history.replaceState(null, '', `/?${query}`)
  await act(async () => {
    render(<Fleet />)
  })
}

const param = (key: string) => new URLSearchParams(location.search).get(key)
const scope = () => screen.getByRole('combobox', { name: /repo/i })
const nav = (name: string) => within(screen.getByRole('navigation')).getByText(name)

async function selectRepo(value: string) {
  await act(async () => {
    fireEvent.change(scope(), { target: { value } })
  })
}

function search(value: string) {
  fireEvent.keyDown(document, { key: 'k', metaKey: true })
  const dialog = within(screen.getByRole('dialog'))
  const input = dialog.getByRole('searchbox')
  expect(input).toHaveFocus()
  fireEvent.change(input, { target: { value } })
  return dialog
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(observedAt) })
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Fleet navigation (#887 AC5, AC7)', () => {
  it('restricts unknown URL scopes to allowed repositories and requires one for Board', async () => {
    const requests = serve()
    await openFleet('repo=private%2Fhidden')
    expect(param('repo')).toBeNull()
    expect(requests).not.toContainEqual(expect.stringContaining('hidden'))
    expect(nav('Board')).toBeDisabled()
    expect(nav('Settings')).toBeVisible()
    const global = search('rnr')
    expect(global.getByText(/rnr_laptop/)).toBeVisible()
    expect(global.getByText(/rnr_office/)).toBeVisible()
    fireEvent.keyDown(global.getByRole('searchbox'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    await selectRepo(pair)
    expect(param('repo')).toBe(pair)
    expect(nav('Board')).toBeEnabled()
  })

  it('returns from Machines with valid filters, dropping an invalid machine on scope change', async () => {
    const requests = serve()
    await openFleet('repo=foomakers%2Fpair&period=week&machine=rnr_laptop')
    expect(scope()).toHaveValue(pair)
    fireEvent.click(nav('Machines'))
    expect(screen.getByRole('heading', { name: 'Machines' })).toBeVisible()
    fireEvent.click(nav('Overview'))
    expect(screen.getByRole('heading', { name: 'Overview' })).toBeVisible()
    expect(param('machine')).toBe('rnr_laptop')
    await selectRepo(docs)
    expect(param('machine')).toBeNull()
    expect(param('period')).toBe('week')
    expect(requests).toContain('/v1/repos/foomakers%2Fdocs/overview?period=week')
  })

  it('scopes matching card and run IDs while allowing navigation to another repository', async () => {
    serve()
    await openFleet()
    await selectRepo(docs)
    const results = search('888')
    expect(results.getByText(/card.*888/i)).toBeVisible()
    expect(results.getByText(/run.*888/i)).toBeVisible()
    const input = results.getByRole('searchbox')
    fireEvent.change(input, { target: { value: 'rnr' } })
    expect(results.getByText(/rnr_office/)).toBeVisible()
    expect(results.queryByText(/rnr_laptop/)).toBeNull()
    fireEvent.change(input, { target: { value: 'pair' } })
    await act(async () => {
      fireEvent.click(results.getByText(/foomakers\/pair/))
    })
    expect(scope()).toHaveValue(pair)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('Last valid Fleet data (#887 AC6)', () => {
  it('labels cached data with its age after an offline reload and isolates repository and period', async () => {
    serve()
    await openFleet('repo=foomakers%2Fpair')
    expect(search('laptop').getByText(/rnr_laptop/)).toBeVisible()
    cleanup()
    vi.setSystemTime(new Date('2026-12-22T15:05:00.000Z'))
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    await openFleet('repo=foomakers%2Fpair')
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(/hub.*(unreachable|offline|unavailable)/i)
    expect(alert).toHaveTextContent(/5\s*m(in(ute)?s?)? ago/i)
    expect(search('laptop').getByText(/rnr_laptop/)).toBeVisible()
    for (const query of ['repo=foomakers%2Fdocs', 'repo=foomakers%2Fpair&period=week']) {
      cleanup()
      await openFleet(query)
      expect(screen.getByRole('alert')).toHaveTextContent(/no (cached|previous|saved|valid|last)/i)
      expect(search('laptop').queryByText(/rnr_laptop/)).toBeNull()
    }
  })

  it('rejects an unsupported overview protocol without displaying it as live data', async () => {
    serve(99)
    await openFleet('repo=foomakers%2Fpair')
    expect(screen.getByRole('alert')).toHaveTextContent(/unsupported.*protocol/i)
    expect(search('laptop').queryByText(/rnr_laptop/)).toBeNull()
  })

  it('resumes live reads automatically when the hub comes back', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    await openFleet()
    expect(screen.getByRole('alert')).toHaveTextContent(/hub/i)
    serve()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(search('office').getByText(/rnr_office/)).toBeVisible()
  })
})
