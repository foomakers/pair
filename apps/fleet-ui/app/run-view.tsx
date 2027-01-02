import {
  DashboardSelect,
  DashboardSurface,
  Progress,
  SegmentedTabs,
  StatusBadge,
  TreeNode,
} from '@pair/brand'
import { useEffect, useState } from 'react'
import { loadRun, type RunDetail, type WorkflowStep } from './fleet'
import { url, type FleetView, type Route } from './use-fleet'

const muted = 'text-sm text-[var(--pair-text-muted)]'
const divided = 'divide-y divide-[var(--pair-dashboard-border)]'
const link = 'hover:underline hover:text-pair-blue dark:hover:text-pair-teal'
const deferred = { contentVisibility: 'auto', containIntrinsicSize: 'auto 54px' } as const

function Breadcrumb({
  view,
  run,
  tab,
  step,
}: {
  view: FleetView
  run: RunDetail
  tab: string
  step: string
}) {
  const { route, navigate } = view
  const origin: { route: Route; scroll: number } | undefined = history.state?.origin
  const list = origin?.route ?? { ...route, key: '', instance: '' }
  const parent = { ...route, key: run.parentKey ?? '', instance: '' }
  return (
    <nav
      aria-label='Breadcrumb'
      className={`mb-5 flex flex-wrap items-center gap-2 break-all ${muted}`}>
      <a
        className={link}
        href={url(list)}
        onClick={event => {
          event.preventDefault()
          navigate(list, origin?.scroll)
        }}>
        {list.page}
      </a>
      {run.parentKey && (
        <>
          {' '}
          /{' '}
          <a
            className={link}
            href={url(parent)}
            onClick={event => {
              event.preventDefault()
              navigate(parent)
            }}>
            {run.parentRun}
          </a>
        </>
      )}
      / <span>{run.runId}</span>
      {tab === 'Workflow' && (
        <>
          {' '}
          / Workflow{' '}
          {step && (
            <>
              {' '}
              / <span>{step}</span>
            </>
          )}
        </>
      )}
    </nav>
  )
}

function RunBlocks({ run, view }: { run: RunDetail; view: FleetView }) {
  const { route, navigate } = view
  const { workflowProgress, instances } = run
  return (
    <>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='min-w-0 break-words'>
          <h1 className='text-4xl font-bold tracking-tight'>
            {run.card && `#${run.card} `}
            {run.runId}
          </h1>
          <p className={`mt-2 ${muted}`}>
            {[run.repo, run.workflow?.name, run.runnerId].filter(Boolean).join(' · ')}
          </p>
        </div>
        {instances.length > 1 && (
          <label
            htmlFor='run-instance'
            className={`flex min-w-0 flex-wrap items-center gap-2 ${muted}`}>
            Instance
            <DashboardSelect
              id='run-instance'
              label='Run instance'
              options={instances.map(id => ({ value: id, label: id }))}
              value={run.instanceId}
              onChange={event => navigate({ key: route.key, instance: event.target.value })}
            />
          </label>
        )}
      </div>
      <DashboardSurface className='my-6'>
        <dl className='flex flex-wrap items-start gap-x-8 gap-y-4 break-all px-6 py-4 font-semibold [&_dt]:mb-2 [&_dt]:text-xs [&_dt]:font-normal [&_dt]:text-[var(--pair-text-muted)]'>
          <div>
            <dt>Status</dt>
            <dd>
              <StatusBadge state={run.state} />
            </dd>
          </div>
          {workflowProgress && (
            <div>
              <dt>Steps</dt>
              <dd>
                <Progress {...workflowProgress} />
              </dd>
            </div>
          )}
          <div>
            <dt>Machine</dt>
            <dd>{run.runnerId}</dd>
          </div>
        </dl>
      </DashboardSurface>
    </>
  )
}

function Activity({ run }: { run: RunDetail }) {
  const active = run.steps.filter(
    step => step.state === 'running' || step.state === 'needs-decision',
  )
  return (
    <div className='space-y-4'>
      {(run.reason || run.summary || !active.length) && (
        <DashboardSurface className='p-6'>
          <h2 className='text-lg font-bold'>Run activity</h2>
          <p className='mt-3'>{run.reason || run.summary || 'No activity summary reported.'}</p>
        </DashboardSurface>
      )}
      {active.map(step => (
        <DashboardSurface key={step.step} className='p-6'>
          <h2 className='flex flex-wrap items-center gap-3 text-lg font-bold'>
            {step.step}
            <StatusBadge state={step.state} />
          </h2>
          <p className='mt-3'>{step.reason || step.summary || 'No step summary reported.'}</p>
        </DashboardSurface>
      ))}
    </div>
  )
}

function WorkflowSummary({ run }: { run: RunDetail }) {
  return (
    <DashboardSurface className={`min-w-0 self-start ${divided}`}>
      <div className='flex flex-wrap items-center justify-between gap-3 p-6'>
        <h2 className='text-lg font-bold'>Workflow</h2>
        <StatusBadge state={run.state} />
      </div>
      <ul className={divided}>
        {run.steps.map(step => (
          <li
            key={step.step}
            style={run.steps.length > 200 ? deferred : undefined}
            className='flex flex-wrap items-center justify-between gap-2 break-all px-6 py-4 text-sm font-semibold'>
            {step.step}
            <StatusBadge state={step.state} />
          </li>
        ))}
        {!run.steps.length && <li className={`p-6 ${muted}`}>No steps reported.</li>}
      </ul>
    </DashboardSurface>
  )
}

interface Branch {
  path: string
  children: Map<string, Branch>
  step?: WorkflowStep
}

function tree(steps: WorkflowStep[]) {
  const roots = new Map<string, Branch>()
  for (const step of steps) {
    let nodes = roots
    let path = ''
    const names = step.step.split('/')
    for (const [index, name] of names.entries()) {
      path = path ? path + '/' + name : name
      const node: Branch = nodes.get(name) ?? { path, children: new Map() }
      if (index === names.length - 1) node.step = step
      nodes.set(name, node)
      nodes = node.children
    }
  }
  return roots
}

function Rounds({ step, max }: { step: WorkflowStep; max: number | undefined }) {
  if (!step.attempts.length)
    return (
      <li className={`p-3 ${muted}`}>{step.reason || step.summary || 'No attempts reported.'}</li>
    )
  return step.attempts.map(({ attempt, round, state, findingCounts }) => (
    <li key={`${round}:${attempt}`} className='flex flex-wrap items-center gap-3 px-3 py-2'>
      <strong>
        {round === undefined ? `Attempt ${attempt}` : `Round ${round}${max ? ' / ' + max : ''}`}
      </strong>
      <StatusBadge state={state} />
      {findingCounts && (
        <span className={muted}>
          {findingCounts.open} open · {findingCounts.resolved} resolved · {findingCounts.new} new
        </span>
      )}
    </li>
  ))
}

function WorkflowTree({ run, select }: { run: RunDetail; select: (step: string) => void }) {
  const loops = new Map(
    (run.workflowProgress?.loops ?? run.loops ?? []).map(loop => [loop.step, loop]),
  )
  function render(nodes: Map<string, Branch>) {
    return Array.from(nodes, ([name, node]) => {
      const loop = loops.get(node.path)
      const label = [name, node.step?.state, loop && `Round ${loop.round} / ${loop.max}`]
        .filter(Boolean)
        .join(' · ')
      return (
        <TreeNode
          key={node.path}
          label={label}
          {...(run.steps.length > 200 && { style: deferred })}
          onExpandedChange={expanded =>
            select(expanded ? node.path : node.path.split('/').slice(0, -1).join('/'))
          }>
          {node.step && <Rounds step={node.step} max={loop?.max} />}
          {render(node.children)}
        </TreeNode>
      )
    })
  }
  return (
    <DashboardSurface>
      <ul
        className={`${divided} [&_button.pair-tree-node-toggle]:w-full [&_button.pair-tree-node-toggle]:px-5 [&_button.pair-tree-node-toggle]:py-4 [&_button.pair-tree-node-toggle]:font-semibold`}>
        {render(tree(run.steps))}
        {!run.steps.length && <li className={`p-6 ${muted}`}>No steps reported.</li>}
      </ul>
    </DashboardSurface>
  )
}

function Detail({ view, run }: { view: FleetView; run: RunDetail }) {
  const [tab, setTab] = useState('Activity')
  const [step, setStep] = useState('')
  return (
    <>
      <Breadcrumb view={view} run={run} tab={tab} step={step} />
      <RunBlocks run={run} view={view} />
      <div className='grid gap-5 lg:grid-cols-[5fr_3fr]'>
        <div className='min-w-0 break-words text-sm [&_.pair-segmented-tab-panel]:mt-5 [&_.pair-segmented-tabs]:w-fit [&_.pair-segmented-tabs]:max-w-full'>
          <SegmentedTabs
            label='Run detail'
            onSelect={setTab}
            tabs={[
              { id: 'Activity', label: 'Activity', content: <Activity run={run} /> },
              {
                id: 'Workflow',
                label: 'Workflow',
                content: <WorkflowTree run={run} select={setStep} />,
              },
              {
                id: 'Chat',
                label: 'Chat',
                content: 'Chat is read-only until the second increment.',
              },
              {
                id: 'Commands',
                label: 'Commands',
                content: 'Commands are unavailable until the second increment.',
              },
            ]}
          />
        </div>
        <WorkflowSummary run={run} />
      </div>
    </>
  )
}

export function RunView({ view }: { view: FleetView }) {
  const { repo, key, instance } = view.route
  const [run, setRun] = useState<RunDetail | null>()
  const allowed = view.repos.includes(repo)
  useEffect(() => {
    if (!allowed) return
    const controller = new AbortController()
    loadRun(repo, key, instance, controller.signal)
      .then(result => {
        if (!controller.signal.aborted) setRun(result)
      })
      .catch(() => {
        if (!controller.signal.aborted) setRun(null)
      })
    return () => controller.abort()
  }, [repo, key, instance, allowed, view.data])
  if (run === null) return <p role='alert'>Run unavailable for this repository and instance.</p>
  if (!run) return <p role='status'>Loading run…</p>
  return <Detail key={run.instanceId} view={view} run={run} />
}
