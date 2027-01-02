import { useEffect, useState } from 'react'
import { loadFleet, type Period, type Snapshot } from './fleet'

export const pages = ['Overview', 'Board', 'Runs', 'Machines', 'Settings'] as const
export interface Route {
  repo: string
  page: (typeof pages)[number]
  machine: string
  run: string
  period: Period
}

const initial: Route = { repo: '', page: 'Overview', machine: '', run: '', period: 'day' }

function fromUrl(): Route {
  const params = new URLSearchParams(location.search)
  return {
    repo: params.get('repo') ?? '',
    page: pages.find(page => page.toLowerCase() === params.get('page')) ?? 'Overview',
    machine: params.get('machine') ?? '',
    run: params.get('run') ?? '',
    period: params.get('period') === 'week' ? 'week' : 'day',
  }
}

function url(route: Route) {
  const params = new URLSearchParams()
  if (route.repo) params.set('repo', route.repo)
  if (route.page !== 'Overview') params.set('page', route.page.toLowerCase())
  if (route.machine) params.set('machine', route.machine)
  if (route.run) params.set('run', route.run)
  params.set('period', route.period)
  return `?${params}`
}

function normalize(route: Route, { repos, data, error }: Snapshot): Route {
  if (error && !repos.length) return route
  const repo = repos.includes(route.repo) ? route.repo : ''
  const page = route.page === 'Board' && !repo ? 'Overview' : route.page
  const machine =
    !data || data.machines.some(m => m.runnerId === route.machine) ? route.machine : ''
  const run =
    !data ||
    [...data.runs, ...data.attention].some(
      r => r.runKey === route.run && (!machine || machine === r.runnerId),
    )
      ? route.run
      : ''
  return { ...route, repo, page, machine, run }
}

function poll(repo: string, period: Period, update: (value: Snapshot) => void) {
  let controller: AbortController
  let disposed = false
  async function refresh() {
    controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 10_000)
    const result = await loadFleet(repo, period, controller.signal)
    window.clearTimeout(timeout)
    if (!disposed) update(result)
  }
  void refresh()
  const timer = window.setInterval(refresh, 15_000)
  return () => {
    disposed = true
    controller.abort()
    window.clearInterval(timer)
  }
}

function clearData(snapshot: Snapshot): Snapshot {
  return snapshot.user ? { repos: snapshot.repos, user: snapshot.user } : snapshot
}

export function useFleet() {
  const [route, setRoute] = useState<Route>()
  const [snapshot, setSnapshot] = useState<Snapshot>({ repos: [] })
  const repo = route?.repo
  const period = route?.period

  useEffect(() => {
    if (snapshot.expired) location.replace('/auth/expired')
    if (snapshot.user?.mode !== 'local' || snapshot.error) return
    // Online monitoring still works when browser policy disables offline storage.
    void navigator.serviceWorker?.register('/fleet-sw.js').catch(() => undefined)
  }, [snapshot.expired, snapshot.user?.mode, snapshot.error])

  useEffect(() => {
    function restore() {
      const next = fromUrl()
      setRoute(next)
      if (next.repo !== repo || next.period !== period) setSnapshot(clearData)
    }
    if (repo === undefined) restore()
    window.addEventListener('popstate', restore)
    return () => window.removeEventListener('popstate', restore)
  }, [repo, period])

  useEffect(() => {
    if (repo === undefined || !period) return
    return poll(repo, period, result => {
      setSnapshot(result)
      if (result.expired) return
      const next = normalize(fromUrl(), result)
      history.replaceState(null, '', url(next))
      setRoute(next)
    })
  }, [repo, period])

  function navigate(changes: Partial<Route>) {
    const next = { ...(route ?? initial), ...changes }
    if (next.repo !== repo && changes.run === undefined) next.run = ''
    if (next.repo !== repo || next.period !== period) setSnapshot(clearData)
    history.pushState(null, '', url(next))
    setRoute(next)
  }

  return { ...snapshot, route: route ?? initial, navigate }
}

export type FleetView = ReturnType<typeof useFleet>
