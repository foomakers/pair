'use client'

import {
  BoltIcon,
  Button,
  Callout,
  DashboardSelect,
  FolderIcon,
  GridPlusIcon,
  PairLogo,
  SlidersIcon,
  TerminalIcon,
  ThemeToggle,
} from '@pair/brand'
import { FleetContent, availability } from './overview'
import { RunView } from './run-view'
import { Search } from './search'
import { pages, useFleet, type FleetView } from './use-fleet'

const icons = {
  Overview: GridPlusIcon,
  Board: FolderIcon,
  Runs: BoltIcon,
  Machines: TerminalIcon,
  Settings: SlidersIcon,
}
const container = 'mx-auto max-w-screen-2xl px-4 sm:px-8 lg:px-14'

function Header({ view }: { view: FleetView }) {
  const { route, navigate, repos } = view
  return (
    <header className='border-b border-[var(--pair-dashboard-border)] bg-[var(--pair-dashboard-surface)]'>
      <div
        className={`${container} flex flex-wrap items-center justify-between gap-3 py-4 text-sm xl:flex-nowrap`}>
        <div className='flex min-w-0 flex-1 items-center gap-3 sm:gap-6 xl:flex-initial'>
          <div className='flex items-center gap-1 text-lg'>
            <PairLogo variant='favicon' size={28} animate={false} />
            <strong className='text-2xl tracking-tight'>pair</strong> Fleet
          </div>
          <div className='min-w-0 max-w-56'>
            <DashboardSelect
              label='Repository'
              variant='repository'
              className='truncate'
              title={route.repo || 'All repositories'}
              options={[
                { value: '', label: 'All repositories' },
                ...repos.map(repo => ({ label: repo, value: repo })),
              ]}
              value={route.repo}
              onChange={event => navigate({ repo: event.target.value })}
            />
          </div>
        </div>
        <nav
          aria-label='Fleet'
          className='order-last flex w-full items-center gap-1 overflow-x-auto py-1 sm:justify-center xl:order-none xl:w-auto'>
          {pages.map(page => {
            const Icon = icons[page]
            const disabled = page === 'Board' && !route.repo
            return (
              <Button
                key={page}
                variant='ghost'
                disabled={disabled}
                title={disabled ? 'Select a repository to view Board' : undefined}
                aria-current={route.page === page ? 'page' : undefined}
                className='inline-flex items-center gap-2 border-none !px-3 text-pair-text-muted-light focus-visible:ring-inset aria-[current=page]:text-pair-blue aria-[current=page]:underline aria-[current=page]:decoration-2 aria-[current=page]:underline-offset-4 dark:text-pair-text-muted-dark dark:aria-[current=page]:text-pair-teal'
                onClick={() => navigate({ page })}>
                <Icon className='h-4 w-4' />
                {page}
              </Button>
            )
          })}
        </nav>
        <div className='flex items-center gap-2'>
          <Search view={view} />
          <div className='[&>button]:!static [&>button]:border-none'>
            <ThemeToggle />
          </div>
        </div>
      </div>
    </header>
  )
}

function Banner({ error, cachedAt }: FleetView) {
  if (!error) return null
  const age =
    cachedAt === undefined ? null : Math.max(0, Math.floor((Date.now() - cachedAt) / 60000))
  return (
    <div role='alert' className='mb-5'>
      <Callout type='warning' title={error}>
        {age === null
          ? 'No cached data for this selection.'
          : `Showing stale pair-hub data from ${age < 1 ? 'less than a minute' : age + ' min'} ago.`}{' '}
        Retrying automatically.
      </Callout>
    </div>
  )
}

function Title({ route, data }: FleetView) {
  return (
    <>
      <h1 className='text-4xl font-bold tracking-tight'>{route.page}</h1>
      <p
        className='mb-6 mt-2 truncate text-sm text-pair-text-muted-light dark:text-pair-text-muted-dark'
        title={route.repo}>
        {route.repo || 'All repositories'}
        {route.page === 'Machines' && data?.machines.length
          ? ` · ${availability(data.machines)}`
          : ''}
      </p>
    </>
  )
}

export default function Fleet() {
  const view = useFleet()
  const { route, data, error } = view
  return (
    <div className='min-h-screen bg-[var(--pair-dashboard-canvas)] text-pair-text-light dark:text-pair-text-dark'>
      <Header view={view} />
      <main className={`${container} py-8`}>
        <Banner {...view} />
        {route.key ? (
          <RunView key={JSON.stringify([route.repo, route.key, route.instance])} view={view} />
        ) : (
          <>
            <Title {...view} />
            {!data && !error && <p role='status'>Loading Fleet…</p>}
            {route.page === 'Runs' && view.historyUnavailable && (
              <p role='status'>Run history unavailable. Showing current activity.</p>
            )}
            {data && <FleetContent data={data} route={route} navigate={view.navigate} />}
            {route.page === 'Board' && <p>Board is unavailable in this read-only view.</p>}
            {route.page === 'Settings' && (
              <p>Fleet is read-only. Use the theme switch in the header to change appearance.</p>
            )}
          </>
        )}
      </main>
    </div>
  )
}
