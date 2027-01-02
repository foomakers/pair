import {
  BoltIcon,
  Button,
  DashboardSurface,
  LinkIcon,
  Progress,
  StatusBadge,
  TerminalIcon,
} from '@pair/brand'
import type { ReactNode } from 'react'
import type { FleetData, Machine, RequestStep, Run } from './fleet'
import { Tokens } from './tokens'
import type { FleetView } from './use-fleet'

type ContentProps = Pick<FleetView, 'route' | 'navigate'> & { data: FleetData }

const muted = 'text-xs text-[var(--pair-text-muted)]'
const accent = 'text-pair-blue dark:text-pair-teal'
const active = `bg-[var(--pair-dashboard-hover)] ${accent}`
const warning = 'bg-[var(--pair-dashboard-canvas)] text-[var(--pair-warning)]'
const row =
  'flex min-h-20 w-full items-center gap-3 !rounded-none !border-x-0 !border-b-0 first:!border-t-0 !px-4 !py-4 text-left text-sm focus-visible:ring-inset sm:!px-6'
const icon = 'hidden h-10 w-10 shrink-0 rounded-xl p-2.5 sm:block'
const divided = 'divide-y divide-[var(--pair-dashboard-border)]'

function age(time: string) {
  const minutes = Math.floor((Date.now() - Date.parse(time)) / 60000)
  if (minutes < 1) return 'just now'
  return minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`
}

function Panel({
  title,
  count,
  action,
  children,
}: {
  title: string
  count: string | number
  action: ReactNode
  children: ReactNode
}) {
  const tone = typeof count === 'string' ? muted : title === 'Active runs' ? active : warning
  return (
    <DashboardSurface role='region' aria-label={title} className={`overflow-hidden ${divided}`}>
      <div className='flex min-h-16 flex-wrap items-center gap-2 px-4 py-3 sm:px-6'>
        <h2 className='text-lg font-bold tracking-tight'>{title}</h2>
        <span
          className={`rounded-full bg-[var(--pair-dashboard-canvas)] px-2.5 py-1 text-xs font-semibold ${tone}`}>
          {count}
        </span>
        <div className={`ml-auto ${muted}`}>{action}</div>
      </div>
      {children}
    </DashboardSurface>
  )
}

function MachineRow({
  machine,
  navigate,
  compact,
}: {
  machine: Machine
  navigate: FleetView['navigate']
  compact: boolean
}) {
  const { runnerId, state, protocol, slots, cliVersion, observedAt, source } = machine
  const supported = protocol !== 'unsupported'
  const details = [
    supported && slots !== undefined && `${slots} slots`,
    !compact && cliVersion && `pair ${cliVersion}`,
    !compact && supported && `v${protocol}`,
    age(observedAt),
    source,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <Button
      variant='ghost'
      className={row}
      onClick={() => navigate({ page: 'Runs', machine: runnerId, run: '' })}>
      <TerminalIcon className={`${icon} ${state === 'online' && supported ? active : muted}`} />
      <span className='min-w-0 flex-1'>
        <span className='block truncate font-mono font-semibold' title={runnerId}>
          {runnerId}
        </span>
        <span className={`mt-1 block break-words ${muted}`} title={observedAt}>
          {details}
        </span>
      </span>
      <StatusBadge state={supported ? state : protocol} />
      <span aria-hidden>›</span>
    </Button>
  )
}

export function availability(machines: Machine[]) {
  const supported = machines.filter(machine => machine.protocol !== 'unsupported')
  const online = supported.filter(machine => machine.state === 'online')
  return `${online.length}/${supported.length} online`
}

function Machines({ data, route, navigate }: ContentProps) {
  const compact = route.page === 'Overview'
  const items = data.machines.filter(m => compact || !route.machine || route.machine === m.runnerId)
  const list = items.map(machine => (
    <MachineRow key={machine.runnerId} machine={machine} navigate={navigate} compact={compact} />
  ))
  const all = (
    <Button
      variant='ghost'
      className={`border-none !px-0 ${accent}`}
      onClick={() => navigate({ page: 'Machines', machine: '', run: '' })}>
      All machines →
    </Button>
  )
  if (!compact)
    return (
      <>
        {route.machine && all}
        <DashboardSurface className={`overflow-hidden ${divided}`}>{list}</DashboardSurface>
      </>
    )
  return (
    <Panel title='Machines' count={availability(items)} action={all}>
      {list}
    </Panel>
  )
}

function ActivityRow({
  item,
  navigate,
}: {
  item: Run | RequestStep
  navigate: FleetView['navigate']
}) {
  const { card, repo, runnerId, runKey, runId, workflow, state } = item
  const request = 'step' in item
  const Icon = request ? LinkIcon : BoltIcon
  const summary = [card && `#${card}`, workflow, repo, runnerId, request && age(item.observedAt)]
    .filter(Boolean)
    .join(' · ')
  return (
    <Button
      variant='ghost'
      className={`${row} ${request ? '!min-h-24' : ''}`}
      onClick={() => navigate({ page: 'Runs', repo, key: runKey })}>
      <Icon className={`${icon} ${request ? warning : active}`} />
      <span className='min-w-0 flex-1'>
        <span className='block truncate font-bold' title={runId}>
          {request ? item.step : runId}
        </span>
        <span className={`mt-1 block break-words sm:truncate ${muted}`} title={summary}>
          {summary}
        </span>
      </span>
      {!request && (
        <span className='hidden sm:block'>
          <Progress {...item.progress} />
        </span>
      )}
      <StatusBadge state={state} />
      <span aria-hidden>›</span>
    </Button>
  )
}

function Activity({
  items,
  title,
  navigate,
}: {
  items: (Run | RequestStep)[]
  title: string
  navigate: FleetView['navigate']
}) {
  const action =
    title === 'Active runs' ? (
      <Button
        variant='ghost'
        className={`border-none !px-0 ${accent}`}
        onClick={() => navigate({ page: 'Runs', machine: '', run: '' })}>
        All runs →
      </Button>
    ) : title === 'Run history' ? (
      'Newest first'
    ) : (
      'Oldest first'
    )
  return (
    <Panel title={title} count={items.length} action={action}>
      {items.map(item => (
        <ActivityRow
          key={`${item.repo}:${item.runKey}:${'step' in item ? item.step : ''}`}
          item={item}
          navigate={navigate}
        />
      ))}
      {!items.length && (
        <p className={`p-6 ${muted}`}>
          {title === 'Needs your attention' ? 'No pending requests' : 'No runs'}
        </p>
      )}
    </Panel>
  )
}

function Runs({ data, route, navigate }: ContentProps) {
  const { machine, run } = route
  const matches = (item: Run | RequestStep) =>
    (!machine || item.runnerId === machine) && (!run || item.runKey === run)
  const requests = data.attention.filter(matches)
  const runs = data.runs
    .filter(matches)
    .sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt))
  return (
    <div className='space-y-5'>
      {(machine || run) && (
        <div className='flex flex-wrap items-center gap-3 text-sm'>
          <code className='break-all'>{machine || run}</code>
          <Button
            variant='ghost'
            className={`border-none ${accent}`}
            onClick={() => navigate({ machine: '', run: '' })}>
            Clear filter
          </Button>
        </div>
      )}
      {requests.length > 0 && (
        <Activity title='Needs your attention' items={requests} navigate={navigate} />
      )}
      {(runs.length > 0 || !requests.length) && (
        <Activity title='Run history' items={runs} navigate={navigate} />
      )}
    </div>
  )
}

export function FleetContent(props: ContentProps) {
  const { data, route, navigate } = props
  if (route.page === 'Settings' || route.page === 'Board') return null
  if (route.page === 'Runs') return <Runs {...props} />
  if (!data.machines.length)
    return (
      <DashboardSurface className='px-6 py-14 text-center'>
        <h2 className='text-lg font-bold tracking-tight'>No machines connected</h2>
        <p className={`mt-2 ${muted}`}>
          To connect a runner, run <code>pair-cli fleet connect</code>.
        </p>
      </DashboardSurface>
    )
  if (route.page === 'Machines') return <Machines {...props} />
  return (
    <div className='grid gap-5 lg:grid-cols-[5fr_3fr]'>
      <Activity title='Needs your attention' items={data.attention} navigate={navigate} />
      <Tokens buckets={data.tokens} period={route.period} navigate={navigate} />
      <Activity
        title='Active runs'
        items={data.runs.filter(run => run.state === 'running')}
        navigate={navigate}
      />
      <Machines {...props} />
    </div>
  )
}
