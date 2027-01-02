'use client'

import {
  BoltIcon,
  Button,
  Callout,
  CheckCircleIcon,
  DashboardSelect,
  DashboardSurface,
  FolderIcon,
  GridPlusIcon,
  PairLogo,
  SlidersIcon,
  StatusBadge,
  TerminalIcon,
  ThemeToggle,
} from '@pair/brand'
import { useState } from 'react'
import { effectiveGrants, type Grant } from './fleet'
import { GrantEditor, RepositoryPicker, useGrantDetails } from './grants'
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
  const { route, navigate, repos, user } = view
  return (
    <header className='border-b border-[var(--pair-dashboard-border)] bg-[var(--pair-dashboard-surface)]'>
      <div
        className={`${container} flex flex-wrap items-center justify-between gap-3 py-4 text-sm xl:flex-nowrap`}>
        <div className='flex min-w-0 basis-full items-center justify-between gap-3 sm:flex-1 sm:justify-start sm:gap-6 xl:flex-initial'>
          <div className='flex shrink-0 items-center gap-1 text-lg'>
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
        <div className='flex w-full items-center gap-2 sm:w-auto'>
          <Button
            variant='ghost'
            className='mr-auto max-w-36 truncate !rounded-full border-none !bg-[var(--pair-dashboard-hover)] !px-3 text-xs hover:underline'
            title={`Account settings for ${user?.login}`}
            onClick={() => navigate({ page: 'Settings' })}>
            <span className='sr-only'>Open settings for </span>
            {user?.mode === 'hosted' && '@'}
            {user?.login}
            <span className='sr-only'> account</span>
          </Button>
          <Search view={view} />
          <div className='[&>button]:!static [&>button]:border-none'>
            <ThemeToggle />
          </div>
        </div>
      </div>
    </header>
  )
}

function SignOut() {
  return (
    <form method='post' action='/auth/logout'>
      <Button type='submit' variant='ghost'>
        Sign out
      </Button>
    </form>
  )
}

function Connections({ user, error }: FleetView) {
  return (
    <DashboardSurface className='divide-y divide-[var(--pair-dashboard-border)]'>
      <h2 className='px-6 py-5 text-lg font-bold tracking-tight'>Connections</h2>
      {['Tracker', 'Code host'].map(name => (
        <div key={name} className='px-6 py-4'>
          <h3 className='font-semibold'>{name}</h3>
          <p className='mt-1 text-[var(--pair-text-muted)]'>Not reported</p>
        </div>
      ))}
      <div className='flex items-center justify-between gap-4 px-6 py-4'>
        <div className='min-w-0'>
          <h3 className='font-semibold'>Hub</h3>
          <p className='mt-1 break-all text-[var(--pair-text-muted)]'>{location.host}</p>
        </div>
        <StatusBadge state={error ? 'offline' : 'online'} />
      </div>
      {user?.mode === 'hosted' && (
        <div className='px-6 py-4'>
          <h3 className='font-semibold'>GitHub account</h3>
          <p className='mt-1 break-all text-[var(--pair-text-muted)]'>@{user.login}</p>
        </div>
      )}
    </DashboardSurface>
  )
}

function EffectivePermissions({ permissions, repo }: { permissions: Grant[]; repo: string }) {
  return (
    <section aria-label='Effective permissions' className='space-y-2'>
      <h3 className='font-semibold'>Effective permissions</h3>
      {permissions.length ? (
        <div className='flex flex-wrap gap-2'>
          {permissions.map(grant => (
            <span key={grant} className='pair-status-badge capitalize' data-tone='success'>
              <CheckCircleIcon /> {grant}
            </span>
          ))}
        </div>
      ) : (
        <p className='text-[var(--pair-text-muted)]'>
          {repo ? 'No repository access.' : 'Select a repository to see your permissions.'}
        </p>
      )}
    </section>
  )
}

function AccessHeading({ hosted }: { hosted: boolean }) {
  return (
    <>
      <h2 className='text-lg font-bold tracking-tight'>
        {hosted ? 'Hosted access' : 'Local access'}
      </h2>
      <p>
        {hosted
          ? 'Your GitHub account needs a separate grant for each repository.'
          : 'Your local hub runs on this computer. Only shared hubs require GitHub sign-in.'}
      </p>
    </>
  )
}

function Settings(view: FleetView) {
  const { user, route } = view
  const [selected, setSelected] = useState('')
  const hosted = user?.mode === 'hosted'
  const admin = hosted && user.admin === true
  const repo = route.repo || selected
  const details = useGrantDetails(admin ? repo : '', view.revision, view.data)
  if (!user) return null

  function renderPermissions() {
    if (!admin || !repo)
      return <EffectivePermissions permissions={effectiveGrants(view, repo)} repo={repo} />
    if (details === undefined) return <p role='status'>Loading permissions…</p>
    const permissions = details?.users.find(account => account.githubId === user.githubId)?.grants
    if (!permissions) return <p role='alert'>Could not load permissions for {repo}.</p>
    return <EffectivePermissions permissions={permissions} repo={repo} />
  }

  return (
    <div className='grid gap-5 text-sm lg:grid-cols-[5fr_3fr]'>
      <Connections {...view} />
      <DashboardSurface className='space-y-4 p-6'>
        <AccessHeading hosted={hosted} />
        {admin && !route.repo && <RepositoryPicker repo={repo} select={setSelected} />}
        {renderPermissions()}
        {hosted && <SignOut />}
      </DashboardSurface>
      {details && <GrantEditor repo={repo} refresh={view.refresh} details={details} />}
    </div>
  )
}

function Banner({ error, cachedAt, user, paused }: FleetView) {
  if (!error) return null
  const age =
    cachedAt === undefined ? null : Math.max(0, Math.floor((Date.now() - cachedAt) / 60000))
  return (
    <div role='alert' className='mb-5'>
      <Callout type='warning' title={error}>
        {user?.mode !== 'local'
          ? ''
          : age === null
            ? 'No cached data for this selection.'
            : `Showing stale pair-hub data from ${age < 1 ? 'less than a minute' : age + ' min'} ago.`}{' '}
        {paused ? 'Try again later by reloading this page.' : 'Retrying automatically.'}
      </Callout>
    </div>
  )
}

function Workspace(view: FleetView) {
  const { route, data, error, user, repos } = view
  if (route.page === 'Settings')
    return <Settings key={JSON.stringify([route.repo, user?.githubId, user?.admin])} {...view} />
  if (route.page === 'Board') return <p>Board is unavailable in this read-only view.</p>
  if (!data) return error ? null : <p role='status'>Loading Fleet…</p>
  if (user?.mode === 'hosted' && !repos.length)
    return (
      <DashboardSurface className='px-6 py-14 text-center'>
        <h2 className='text-lg font-bold tracking-tight'>No repository access</h2>
        <p className='mt-2 text-sm text-[var(--pair-text-muted)]'>
          Ask the hub administrator to grant your GitHub account access to a repository.
        </p>
      </DashboardSurface>
    )
  return <FleetContent data={data} route={route} navigate={view.navigate} />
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
  const { route, error, user } = view
  if (!user)
    return (
      <main className={`${container} py-8`}>
        {error ? <Banner {...view} /> : <p role='status'>Loading Fleet…</p>}
        {error && location.protocol === 'https:' && <SignOut />}
      </main>
    )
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
            {route.page === 'Runs' && view.historyUnavailable && (
              <p role='status'>Run history unavailable. Showing current activity.</p>
            )}
            <Workspace {...view} />
          </>
        )}
      </main>
    </div>
  )
}
