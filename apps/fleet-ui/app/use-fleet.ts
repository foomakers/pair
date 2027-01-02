import { useEffect, useReducer, useRef, useState } from 'react'
import { loadFleet, type Period, type Snapshot } from './fleet'

export const pages = ['Overview', 'Board', 'Runs', 'Machines', 'Settings'] as const
export interface Route {
  repo: string
  page: (typeof pages)[number]
  machine: string
  run: string
  key: string
  instance: string
  period: Period
}

const initial: Route = {
  repo: '',
  page: 'Overview',
  machine: '',
  run: '',
  period: 'day',
  key: '',
  instance: '',
}

function fromUrl(): Route {
  const params = new URLSearchParams(location.search)
  const key = location.pathname === '/run' ? (params.get('key') ?? '') : ''
  return {
    repo: params.get('repo') ?? '',
    page: key
      ? 'Runs'
      : (pages.find(page => page.toLowerCase() === params.get('page')) ?? 'Overview'),
    key,
    instance: params.get('instance') ?? '',
    machine: params.get('machine') ?? '',
    run: params.get('run') ?? '',
    period: params.get('period') === 'week' ? 'week' : 'day',
  }
}

export function url(route: Route) {
  const params = new URLSearchParams()
  if (route.repo) params.set('repo', route.repo)
  if (route.page !== 'Overview') params.set('page', route.page.toLowerCase())
  if (route.machine) params.set('machine', route.machine)
  if (route.run) params.set('run', route.run)
  params.set('period', route.period)
  if (route.key) {
    params.set('key', route.key)
    if (route.instance) params.set('instance', route.instance)
    return `/run?${params}`
  }
  return `/?${params}`
}

function normalize(route: Route, { repos, data, error }: Snapshot): Route {
  if (error && !repos.length) return route
  const repo = repos.includes(route.repo) ? route.repo : ''
  if (route.key && repo) return route
  const page = route.page === 'Board' && !repo ? 'Overview' : route.page
  return { ...route, repo, page, ...filters(route, data), key: '', instance: '' }
}

function filters(route: Route, data: Snapshot['data']) {
  const machine =
    !data || data.machines.some(m => m.runnerId === route.machine) ? route.machine : ''
  const run =
    !data ||
    [...data.runs, ...data.attention].some(
      r => r.runKey === route.run && (!machine || machine === r.runnerId),
    )
      ? route.run
      : ''
  return { machine, run }
}

function poll(
  repo: string,
  period: Period,
  includeHistory: boolean,
  update: (value: Snapshot) => void,
) {
  let controller: AbortController
  let disposed = false
  let timer: number
  let retries = 0
  async function refresh() {
    controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 10_000)
    const result = await loadFleet(repo, period, controller.signal, includeHistory)
    window.clearTimeout(timeout)
    if (disposed) return
    const delay = result.retryAfter ? Math.max(15, result.retryAfter) * 2 ** retries : 15
    retries = result.retryAfter ? retries + 1 : 0
    // Stop after three retries or if the browser timer would overflow.
    if (retries > 3 || delay * 1000 > 2_147_483_647) {
      update({ ...result, paused: true })
      return
    }
    update(result)
    if (!result.expired) timer = window.setTimeout(refresh, delay * 1000)
  }
  void refresh()
  return () => {
    disposed = true
    controller.abort()
    window.clearTimeout(timer)
  }
}

function clearData(snapshot: Snapshot): Snapshot {
  return snapshot.user ? { repos: snapshot.repos, user: snapshot.user } : snapshot
}

function useScrollPosition(snapshot: Snapshot, page?: Route['page']) {
  const position = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!snapshot.data || position.current === undefined) return
    window.scrollTo(0, position.current)
    position.current = undefined
  }, [snapshot, page])
  return position
}

function pushRoute(route: Route, next: Route) {
  const origin = route.key ? history.state?.origin : { route, scroll: window.scrollY }
  if (next.key && !route.key) history.replaceState({ ...history.state, scroll: window.scrollY }, '')
  history.pushState(next.key ? { origin } : null, '', url(next))
  if (next.key && window.scrollY) window.scrollTo(0, 0)
}

export function useFleet() {
  const [revision, refresh] = useReducer((value: number) => value + 1, 0)
  const [route, setRoute] = useState<Route>()
  const [snapshot, setSnapshot] = useState<Snapshot>({ repos: [] })
  const repo = route?.repo
  const period = route?.period
  const includeHistory = route?.page === 'Runs' && !route.key
  const position = useScrollPosition(snapshot, route?.page)

  useEffect(() => {
    if (snapshot.expired) location.replace('/auth/expired')
    if (snapshot.user?.mode !== 'local' || snapshot.error) return
    // Online monitoring still works when browser policy disables offline storage.
    void navigator.serviceWorker?.register('/fleet-sw.js').catch(() => undefined)
  }, [snapshot.expired, snapshot.user?.mode, snapshot.error])

  useEffect(() => {
    function restore() {
      const next = fromUrl()
      position.current = history.state?.scroll
      setRoute(next)
      if (next.repo !== repo || next.period !== period) setSnapshot(clearData)
    }
    if (repo === undefined) restore()
    window.addEventListener('popstate', restore)
    return () => window.removeEventListener('popstate', restore)
  }, [repo, period, position])

  useEffect(() => {
    if (repo === undefined || !period) return
    return poll(repo, period, includeHistory, result => {
      setSnapshot(result)
      if (result.expired) return
      const next = normalize(fromUrl(), result)
      history.replaceState(history.state, '', url(next))
      setRoute(next)
    })
  }, [repo, period, includeHistory, revision])

  function navigate(changes: Partial<Route>, scroll?: number) {
    const next = { ...(route ?? initial), key: '', instance: '', ...changes }
    position.current = scroll
    if (next.repo !== repo && changes.run === undefined) next.run = ''
    if (next.repo !== repo || next.period !== period) setSnapshot(clearData)
    pushRoute(route ?? initial, next)
    setRoute(next)
  }

  return { ...snapshot, route: route ?? initial, navigate, refresh, revision }
}

export type FleetView = ReturnType<typeof useFleet>
