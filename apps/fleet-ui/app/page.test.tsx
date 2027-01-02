import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FleetData } from './fleet'
import Fleet from './page'

const pair = 'foomakers/pair'
const docs = 'foomakers/docs'
const observedAt = '2026-12-22T15:00:00.000Z'
const hub = { protocol: 1, source: 'pair-hub', observedAt }
const hosted = { mode: 'hosted', login: 'octo', githubId: 42 }

function overview(repo: string, runnerId = repo === pair ? 'rnr_laptop' : 'rnr_office'): FleetData {
  const source = `pair-runner/${runnerId}`
  const runId = 'implement-888'
  return {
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

function serve(
  read: (repo: string, period: string) => FleetData & { protocol?: number } = repo =>
    overview(repo),
  repos = [pair, docs],
  identity: { mode: string; login: string } = { mode: 'local', login: 'local' },
  deniedPath?: string,
) {
  const requests: string[] = []
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href)
    requests.push(url.pathname + url.search)
    if (url.pathname === deniedPath) return new Response(null, { status: 401 })
    if (url.pathname === '/v1/me') return Response.json(identity)
    if (url.pathname === '/v1/repos') return Response.json({ ...hub, repos })
    const repo = repos.find(r => url.pathname === `/v1/repos/${encodeURIComponent(r)}/overview`)
    const period = url.searchParams.get('period')
    if (!repo || (period !== 'day' && period !== 'week')) {
      return new Response(null, { status: 400 })
    }
    return Response.json({ ...hub, repo, ...read(repo, period) })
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
const scope = () => within(screen.getByRole('banner')).getByRole('combobox', { name: /repo/i })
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

const panel = (name: RegExp) => screen.getByRole('region', { name })

function withRequest(repo: string) {
  const data = overview(repo)
  const run = data.runs[0]!
  data.attention.push({
    ...run,
    runId: 'review-901',
    runKey: `${run.runnerId}:review-901`,
    card: '901',
    workflow: 'review',
    step: repo === pair ? 'confirm-merge' : 'approve-docs',
    state: 'needs-decision',
    observedAt: repo === pair ? observedAt : '2026-12-22T14:45:00.000Z',
  })
  return data
}

describe('Fleet Overview (#887 AC1, AC5)', () => {
  it('orders requests across repositories by oldest first and shows both active runs', async () => {
    serve(withRequest)
    await openFleet()
    expect(panel(/attention/i)).toHaveTextContent(/approve-docs.*confirm-merge/)
    const active = panel(/active runs/i)
    expect(active).toHaveTextContent(pair)
    expect(active).toHaveTextContent(docs)
    expect(active).toHaveTextContent('rnr_laptop')
    expect(active).toHaveTextContent('rnr_office')
    await selectRepo(docs)
    expect(panel(/attention/i)).not.toHaveTextContent('confirm-merge')
    expect(panel(/active runs/i)).not.toHaveTextContent('rnr_laptop')
  })

  it('counts shared runners once and marks unsupported machines outside availability totals', async () => {
    serve(repo => {
      const data = overview(repo)
      if (repo === docs) {
        data.machines.push(...overview(pair).machines)
        data.machines.push({ ...overview(repo, 'rnr_old').machines[0]!, protocol: 'unsupported' })
      }
      return data
    })
    await openFleet()
    const machines = panel(/machines/i)
    expect(machines).toHaveTextContent(/2\s*\/\s*2 online/i)
    expect(within(machines).getByText('rnr_laptop')).toBeVisible()
    expect(machines).toHaveTextContent('rnr_office')
    fireEvent.click(nav('Machines'))
    expect(screen.getByRole('main')).toHaveTextContent(/rnr_old.*unsupported/i)
  })

  it('labels the token trend, separates missing data and reloads the selected period', async () => {
    const requests = serve((repo, period) => ({
      ...overview(repo),
      tokens: [
        { start: '2026-12-22T00:00:00.000Z', measured: 120, estimated: 37, unknown: 2 },
        ...(period === 'week'
          ? [{ start: '2026-12-21T00:00:00.000Z', measured: 40, estimated: 5, unknown: 1 }]
          : []),
      ],
    }))
    await openFleet()
    expect(screen.getByRole('img', { name: /token/i })).toBeVisible()
    expect(panel(/token/i)).toHaveTextContent(/240 measured.*74 estimated.*4 (missing|unknown)/i)
    await selectRepo(pair)
    expect(panel(/token/i)).toHaveTextContent(/120 measured.*37 estimated.*2 (missing|unknown)/i)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /week|7 days/i }))
    })
    expect(requests).toContain('/v1/repos/foomakers%2Fpair/overview?period=week')
    expect(panel(/token/i)).toHaveTextContent(/160 measured.*42 estimated.*3 (missing|unknown)/i)
  })

  it('distinguishes absent telemetry from measured zero', async () => {
    serve()
    await openFleet()
    expect(panel(/token/i)).toHaveTextContent(/no (token|data|telemetry)|missing|unavailable/i)
    expect(panel(/token/i)).not.toHaveTextContent(/\b0 measured/i)
  })
})

describe('Fleet Machines and Runs (#887 AC1, AC2, AC5)', () => {
  it.each([
    ['stale', 2],
    ['offline', 5],
  ] as const)(
    'shows snapshot age and source when an online machine becomes %s',
    async (state, minutes) => {
      const data = overview(pair)
      serve(() => data, [pair])
      await openFleet('page=machines')
      expect(screen.getByText(/^online$/i)).toBeVisible()
      data.machines[0]!.state = state
      vi.setSystemTime(Date.parse(observedAt) + minutes * 60_000)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000)
      })
      const main = screen.getByRole('main')
      expect(main).toHaveTextContent(new RegExp(state, 'i'))
      expect(main).toHaveTextContent(new RegExp(`${minutes}\\s*m(in(ute)?s?)? ago`, 'i'))
      expect(main).toHaveTextContent('pair-runner/rnr_laptop')
    },
  )

  it('opens Runs filtered to the selected machine', async () => {
    serve()
    await openFleet()
    fireEvent.click(nav('Machines'))
    fireEvent.click(screen.getByText('rnr_office'))
    expect(param('machine')).toBe('rnr_office')
    expect(screen.getByRole('heading', { name: 'Runs' })).toBeVisible()
    expect(screen.getByRole('main')).toHaveTextContent(docs)
    expect(screen.getByRole('main')).not.toHaveTextContent(pair)
  })

  it('opens a parked search result without unrelated active runs', async () => {
    serve(withRequest)
    await openFleet()
    const results = search('review-901')
    await act(async () => {
      fireEvent.click(results.getByText(/review-901.*foomakers\/docs/))
    })
    expect(param('repo')).toBe(docs)
    expect(param('run')).toBe('rnr_office:review-901')
    const main = screen.getByRole('main')
    expect(main).toHaveTextContent('approve-docs')
    expect(main).not.toHaveTextContent(/confirm-merge|888/)
  })

  it('clears a selected run even when another repository has the same runner and run ID', async () => {
    serve(repo => overview(repo, 'rnr_shared'))
    await openFleet('repo=foomakers%2Fpair&page=runs&run=rnr_shared%3Aimplement-888')
    expect(param('run')).toBe('rnr_shared:implement-888')
    await selectRepo(docs)
    expect(param('run')).toBeNull()
  })
})

describe('Empty Fleet (#887 AC3)', () => {
  it('offers connection instructions with no repositories', async () => {
    serve(undefined, [])
    await openFleet()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('main')).toHaveTextContent('pair-cli fleet connect')
  })

  it('shows the full repository name on hover and connect guidance when no machine is present', async () => {
    const long = `foomakers/${'long-repository-name-'.repeat(4)}app`
    serve(
      repo =>
        repo === long ? { machines: [], attention: [], runs: [], tokens: [] } : overview(repo),
      [pair, long],
    )
    await openFleet()
    await selectRepo(long)
    expect(scope()).toHaveAttribute('title', long)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('main')).toHaveTextContent('pair-cli fleet connect')
    fireEvent.click(nav('Machines'))
    expect(screen.getByRole('main')).toHaveTextContent('pair-cli fleet connect')
  })
})

const logout = /sign out|log out/i
function sharedHub() {
  const replace = vi.fn()
  vi.stubGlobal('location', Object.assign(new URL('https://hub.example.org/'), { replace }))
  return replace
}

describe('Fleet sign-out and retries (#892 T-5)', () => {
  it('AC3 identifies local access without a sign-out action', async () => {
    serve()
    await openFleet('page=settings')
    expect(screen.getByRole('banner')).toHaveTextContent(/\blocal\b/i)
    expect(screen.getByRole('main')).toHaveTextContent(/\blocal\b/i)
    expect(screen.queryByRole('button', { name: logout })).toBeNull()
  })

  it('AC2 and AC6 show the hosted account and submit sign-out from Settings', async () => {
    serve(undefined, [], hosted)
    await openFleet()
    expect(screen.getByRole('banner')).toHaveTextContent('octo')
    fireEvent.click(nav('Settings'))
    const main = screen.getByRole('main')
    expect(main).toHaveTextContent(/hosted/i)
    expect(main).toHaveTextContent('octo')
    const form = within(main).getByRole('button', { name: logout }).closest('form')
    expect(form?.method).toBe('post')
    expect(form).toHaveAttribute('action', '/auth/logout')
  })

  it.each(['refresh', 'reload'])(
    'PR1002-01 AC6 keeps sign-out without workspace data on a hosted 503 during %s',
    async phase => {
      sharedHub()
      serve(undefined, [pair], hosted)
      await openFleet()
      fireEvent.click(nav('Settings'))
      vi.stubGlobal('fetch', async () => new Response(null, { status: 503 }))
      if (phase === 'reload') {
        cleanup()
        await openFleet('page=settings')
      } else {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(15_000)
        })
      }
      expect(document.body).not.toHaveTextContent(/rnr_laptop|foomakers|octo/)
      const form = screen.getByRole('button', { name: logout }).closest('form')
      expect(form?.method).toBe('post')
      expect(form).toHaveAttribute('action', '/auth/logout')
    },
  )

  it('PR1002-03 waits for the GitHub retry delay before resuming polling', async () => {
    sharedHub()
    const limited = vi.fn(
      async () =>
        new Response(null, {
          status: 429,
          headers: { 'retry-after': '75' },
        }),
    )
    vi.stubGlobal('fetch', limited)
    await openFleet()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(74_999)
    })
    expect(limited).toHaveBeenCalledOnce()
    expect(screen.getByRole('alert')).toHaveTextContent(/rate limit/i)
    expect(screen.getByRole('button', { name: logout })).toBeVisible()
    serve(undefined, [], hosted)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(screen.getByRole('banner')).toHaveTextContent('octo')
  })

  it('PR1002-03 backs off and stops after three throttled retries', async () => {
    sharedHub()
    const limited = vi.fn(async () => new Response(null, { status: 429 }))
    vi.stubGlobal('fetch', limited)
    await openFleet()
    for (const delay of [60_000, 120_000, 240_000]) {
      limited.mockClear()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(delay - 1)
      })
      expect(limited).not.toHaveBeenCalled()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(limited).toHaveBeenCalledOnce()
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600_000)
    })
    expect(limited).toHaveBeenCalledOnce()
    expect(screen.getByRole('alert')).toHaveTextContent(/try again later/i)
  })
})

describe('Fleet access (#892 T-5)', () => {
  it('AC2 explains missing grants instead of suggesting a runner connection', async () => {
    serve(undefined, [], hosted)
    await openFleet()
    const main = screen.getByRole('main')
    expect(main).toHaveTextContent(/grant|repository access|access to .*repositories/i)
    expect(main).not.toHaveTextContent(/no machines|fleet connect/i)
  })

  it('AC2 distinguishes an authorized repository without machines', async () => {
    serve(() => ({ machines: [], attention: [], runs: [], tokens: [] }), [pair], hosted)
    await openFleet('repo=foomakers%2Fpair')
    expect(screen.getByRole('main')).toHaveTextContent(/no machines/i)
  })

  it('AC1 never persists hosted data or registers the offline worker', async () => {
    const register = vi.fn().mockResolvedValue({})
    vi.stubGlobal('navigator', { serviceWorker: { register } })
    serve(undefined, [pair], hosted)
    await openFleet()
    expect(panel(/machines/i)).toHaveTextContent('rnr_laptop')
    expect(Object.values(localStorage).join()).not.toMatch(/foomakers|rnr_laptop|octo/)
    expect(register).not.toHaveBeenCalled()
  })

  it('AC1 keeps browser snapshots private on an offline hosted reload', async () => {
    serve(undefined, [pair])
    await openFleet()
    cleanup()
    sharedHub()
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    await openFleet()
    expect(screen.getByRole('alert')).toBeVisible()
    expect(document.body).not.toHaveTextContent(/rnr_laptop|foomakers/)
  })

  it('AC1 returns to sign-in before loading a workspace on an initial 401', async () => {
    const replace = sharedHub()
    const requests = serve(undefined, [pair], hosted, '/v1/me')
    await openFleet()
    expect(document.body).not.toHaveTextContent(/rnr_laptop|foomakers/)
    expect(requests).toEqual(['/v1/me'])
    expect(replace).toHaveBeenCalledWith('/auth/expired')
  })

  it.each(['/v1/repos', '/v1/repos/foomakers%2Fpair/overview', '/v1/repos/foomakers%2Fpair/runs'])(
    'AC4 clears the workspace and returns to sign-in on 401 at %s',
    async path => {
      const replace = sharedHub()
      serve(undefined, [pair], hosted)
      await openFleet()
      expect(panel(/machines/i)).toHaveTextContent('rnr_laptop')
      serve(undefined, [pair], hosted, path)
      if (path.endsWith('/runs')) location.search = '?page=runs'
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000)
      })
      expect(document.body).not.toHaveTextContent(/rnr_laptop|foomakers|octo/)
      expect(replace).toHaveBeenCalledWith('/auth/expired')
    },
  )
})

const settingsPath = 'page=settings&repo=foomakers%2Fpair'
const admin = { ...hosted, admin: true }
const effective = () => panel(/effective|your (access|permissions|grants)/i)
const audit = () => panel(/audit/i)
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => {
    resolve = done
  })
  return { promise, resolve }
}

function toggle(user: string, grant: string) {
  const name = new RegExp(`(?=.*${user})(?=.*${grant})`, 'i')
  return screen.queryByRole('switch', { name }) ?? screen.getByRole('checkbox', { name })
}

function serveSettings(
  permissions: Record<string, string[]>,
  grants?: (repo: string, request: Request) => Response | Promise<Response>,
) {
  const requests = serve(undefined, [pair, docs], grants ? admin : hosted)
  const fallback = fetch
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href)
    if (url.pathname === '/v1/repos')
      return Response.json({ ...hub, repos: Object.keys(permissions), permissions })
    if (grants && url.pathname === '/v1/admin/grants') {
      const request = new Request(input instanceof Request ? input : url, init)
      const repo = url.searchParams.get('repo')
      if (!repo && request.method === 'GET') return Response.json({ repos: [pair, docs] })
      return grants(repo ?? '', request)
    }
    return fallback(input, init)
  })
  return requests
}

describe('Fleet repository permissions (#893)', () => {
  it.each([true, false])(
    'updates admin effective grants after another session changes Control (%s)',
    async enabled => {
      let grants = enabled ? [] : ['control']
      serveSettings({ [pair]: ['view'] }, () =>
        Response.json({ users: [{ ...admin, grants }], audit: [] }),
      )
      await openFleet(`page=settings&repo=${encodeURIComponent(pair)}`)
      expect(effective().textContent?.toLowerCase().includes('control')).toBe(!enabled)
      grants = enabled ? ['control'] : []
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000)
      })
      expect(effective().textContent?.toLowerCase().includes('control')).toBe(enabled)
    },
  )

  it('AC4 shows all local permissions except approve', async () => {
    serve()
    await openFleet(settingsPath)
    const summary = effective()
    for (const grant of ['view', 'transcript', 'control', 'launch'])
      expect(summary).toHaveTextContent(new RegExp(grant, 'i'))
    expect(summary).not.toHaveTextContent(/approve/i)
  })

  it('AC6 scopes effective permissions for non-admins without fetching editing or audit data', async () => {
    const requests = serveSettings({ [pair]: ['view'], [docs]: ['view', 'launch'] })
    await openFleet(settingsPath)
    expect(effective()).toHaveTextContent(/view/i)
    expect(effective()).not.toHaveTextContent(/launch/i)
    await selectRepo(docs)
    expect(effective()).toHaveTextContent(/launch/i)
    expect(requests.some(path => path.startsWith('/v1/admin/'))).toBe(false)
    expect(screen.queryByRole('region', { name: /audit/i })).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
    const main = screen.getByRole('main')
    expect(main).toHaveTextContent(/tracker/i)
    expect(main).toHaveTextContent(/code host/i)
  })

  it('AC6 shows the signed-in admin’s grants without View across repository switches', async () => {
    serveSettings({}, repo =>
      Response.json({
        users: [
          { ...admin, githubId: 43, grants: ['approve'] },
          { ...admin, grants: repo === docs ? ['control'] : [] },
        ],
        audit: [],
      }),
    )
    await openFleet('page=settings')
    const selector = within(screen.getByRole('main')).getByRole('combobox', { name: /repo/i })
    for (const repo of [docs, pair, docs]) {
      await act(async () => {
        fireEvent.change(selector, { target: { value: repo } })
      })
      expect(effective()).toHaveTextContent(repo === docs ? /control/i : /no repository access/i)
      expect(effective()).not.toHaveTextContent(/approve|view/i)
      expect(within(scope()).queryByRole('option', { name: repo })).toBeNull()
    }
  })

  it('AC6 lets an admin grant their first view without already seeing the repo', async () => {
    const write = vi.fn()
    const permissions: Record<string, string[]> = {}
    serveSettings(permissions, async (repo, request) => {
      if (request.method !== 'GET') {
        write(request.method, await request.json())
        permissions[pair] = ['view']
        return Response.json({})
      }
      return Response.json({ users: [{ ...admin, grants: permissions[repo] ?? [] }], audit: [] })
    })
    await openFleet('page=settings')
    const selector = within(screen.getByRole('main')).getByRole('combobox', { name: /repo/i })
    await act(async () => {
      fireEvent.change(selector, { target: { value: pair } })
    })
    await act(async () => {
      fireEvent.click(toggle('octo', 'view'))
    })
    expect(write).toHaveBeenCalledWith('PUT', { repo: pair, githubId: 42, grant: 'view' })
    expect(effective()).toHaveTextContent(/view/i)
    expect(within(scope()).getByRole('option', { name: pair })).toBeInTheDocument()
  })
})

describe('Fleet grant changes and audit history (#893)', () => {
  it('preserves a pending failed revocation and focus across a poll', async () => {
    const pending = deferred<Response>()
    const user = { login: 'mira', githubId: 81, admin: false, grants: ['view', 'control'] }
    serveSettings({ [pair]: ['view'] }, (_, request) =>
      request.method === 'GET'
        ? Response.json({ users: [{ ...admin, grants: ['view'] }, user], audit: [] })
        : pending.promise,
    )
    await openFleet(settingsPath)
    const control = toggle('mira.*81', 'control')
    control.focus()
    await act(async () => {
      fireEvent.click(control)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })
    expect(toggle('mira.*81', 'control')).toBe(control)
    expect(control).toHaveFocus()
    await act(async () => {
      pending.resolve(new Response(null, { status: 500 }))
    })
    expect(screen.getByRole('alert')).toBeVisible()
    expect(control).toBeChecked()
  })

  it('AC5 confirms a control revocation only on success and shows the returned audit event', async () => {
    const pending = deferred<Response>()
    const write = vi.fn()
    const user = { login: 'mira', githubId: 81, admin: false, grants: ['view', 'control'] }
    const event = {
      actor: 'octo',
      actorGithubId: 42,
      target: 'mira',
      targetGithubId: 81,
      grant: 'control',
      op: 'revoke',
      at: observedAt,
    }
    serveSettings({ [pair]: ['view'] }, async (_, request) => {
      if (request.method === 'GET')
        return Response.json({
          users: [{ ...admin, grants: ['view'] }, { ...user, githubId: 82, grants: [] }, user],
          audit: user.grants.includes('control') ? [] : [event],
        })
      write(request.method, await request.json())
      return pending.promise
    })
    await openFleet(settingsPath)
    const control = () => toggle('mira.*81', 'control')
    expect(screen.getByText(/mira.*81/)).toBeVisible()
    expect(screen.getByText(/mira.*82/)).toBeVisible()
    expect(toggle('mira.*82', 'control')).not.toBeChecked()
    expect(control()).toBeChecked()
    await act(async () => {
      fireEvent.click(control())
    })
    expect(write).toHaveBeenCalledWith('DELETE', { repo: pair, githubId: 81, grant: 'control' })
    expect(control()).toBeChecked()
    expect(audit()).not.toHaveTextContent(/revoke/i)
    await act(async () => {
      user.grants.pop()
      pending.resolve(Response.json({}))
    })
    expect(control()).not.toBeChecked()
    const history = audit()
    expect(within(history).getByRole('cell', { name: /octo.*42/ })).toBeVisible()
    expect(within(history).getByRole('cell', { name: /mira.*81/ })).toBeVisible()
    for (const term of [/control/i, /revok/i, /2026/]) expect(history).toHaveTextContent(term)
  })

  it('AC6 keeps a denied grant off and reports the failed change', async () => {
    serveSettings({ [pair]: ['view'] }, (_, request) =>
      request.method === 'GET'
        ? Response.json({ users: [{ ...admin, grants: ['view'] }], audit: [] })
        : new Response(null, { status: 500 }),
    )
    await openFleet(settingsPath)
    await act(async () => {
      fireEvent.click(toggle('octo', 'approve'))
    })
    expect(screen.getByRole('alert')).toBeVisible()
    expect(toggle('octo', 'approve')).not.toBeChecked()
    expect(effective()).not.toHaveTextContent(/approve/i)
  })
})

describe('Fleet grant repository switching (#893)', () => {
  it('does not restore stale grants while a reselected repository is loading', async () => {
    const pending = deferred<void>()
    let visits = 0
    const user = { login: 'mira', githubId: 81, admin: false, grants: ['control'] }
    serveSettings({ [pair]: ['view'], [docs]: ['view'] }, repo => {
      if (repo === docs || (repo === pair && ++visits > 1))
        return pending.promise.then(() => Response.json({ users: [user], audit: [] }))
      return Response.json({ users: [user], audit: [] })
    })
    await openFleet('page=settings')
    const selector = within(screen.getByRole('main')).getByRole('combobox', { name: /repo/i })
    await act(async () => {
      fireEvent.change(selector, { target: { value: pair } })
    })
    expect(toggle('mira', 'control')).toBeChecked()
    await act(async () => {
      fireEvent.change(selector, { target: { value: docs } })
    })
    await act(async () => {
      fireEvent.change(selector, { target: { value: pair } })
    })
    expect(screen.getByRole('main')).not.toHaveTextContent(/mira/)
    await act(async () => {
      pending.resolve()
    })
    expect(toggle('mira', 'control')).toBeChecked()
  })

  it('AC6 clears grants and history during a switch and ignores a late response', async () => {
    const slow = deferred<void>()
    const user = { login: 'mira', githubId: 81, admin: false }
    const event = {
      actor: 'alex',
      actorGithubId: 78,
      target: 'mira',
      targetGithubId: 81,
      grant: 'approve',
      op: 'grant',
      at: observedAt,
    }
    const docsSettings = {
      users: [{ ...user, grants: ['launch'] }],
      audit: [{ ...event, actor: 'jules', actorGithubId: 79, grant: 'launch' }],
    }
    serveSettings({ [pair]: ['view'], [docs]: ['view'] }, repo =>
      repo === docs
        ? slow.promise.then(() => Response.json(docsSettings))
        : Response.json({ users: [{ ...user, grants: ['approve'] }], audit: [event] }),
    )
    await openFleet(settingsPath)
    expect(toggle('mira', 'approve')).toBeChecked()
    for (const grant of ['view', 'transcript', 'control', 'launch'])
      expect(toggle('mira', grant)).not.toBeChecked()
    expect(audit()).toHaveTextContent(/alex/)
    await selectRepo(docs)
    expect(screen.getByRole('main')).not.toHaveTextContent(/mira|alex/)
    await selectRepo(pair)
    await act(async () => {
      slow.resolve()
    })
    expect(toggle('mira', 'approve')).toBeChecked()
    expect(audit()).toHaveTextContent(/alex/)
    await selectRepo(docs)
    expect(toggle('mira', 'launch')).toBeChecked()
    expect(toggle('mira', 'approve')).not.toBeChecked()
    expect(audit()).toHaveTextContent(/jules/)
    expect(audit()).not.toHaveTextContent(/alex/)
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
    serve(repo => ({ ...overview(repo), protocol: 99 }))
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
