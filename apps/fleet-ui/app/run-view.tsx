import {
  Button,
  DashboardSelect,
  DashboardSurface,
  Progress,
  SegmentedTabs,
  StatusBadge,
  TreeNode,
} from '@pair/brand'
import { useEffect, useState } from 'react'
import { effectiveGrants, loadRun, type RunDetail, type WorkflowStep } from './fleet'
import { duration, StepDetail } from './step-detail'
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

function Timing({ elapsedMs, workMs }: RunDetail) {
  if (elapsedMs === null || workMs === null)
    return (
      <div>
        <dt>Duration</dt>
        <dd>Timing unavailable</dd>
      </div>
    )
  return (
    <>
      <div>
        <dt>Elapsed</dt>
        <dd>{duration(elapsedMs)}</dd>
      </div>
      <div>
        <dt>Cumulative work</dt>
        <dd>{duration(workMs)}</dd>
      </div>
    </>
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
          <Timing {...run} />
          <div>
            <dt>Measured tokens</dt>
            <dd>{run.measuredTokens ?? 'Unknown'}</dd>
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

function Rounds({
  run,
  step,
  max,
}: {
  run: RunDetail | undefined
  step: WorkflowStep
  max: number | undefined
}) {
  if (!step.attempts.length)
    return (
      <li className={`p-3 ${muted}`}>{step.reason || step.summary || 'No attempts reported.'}</li>
    )
  return step.attempts.map(attempt => (
    <StepDetail
      key={`${attempt.round}:${attempt.attempt}`}
      run={run}
      step={step.step}
      attempt={attempt}
      max={max}
    />
  ))
}

function WorkflowTree({
  run,
  select,
  transcript,
}: {
  run: RunDetail
  select: (step: string) => void
  transcript: boolean
}) {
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
          {node.step && (
            <Rounds run={transcript ? run : undefined} step={node.step} max={loop?.max} />
          )}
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

function Chat() {
  return (
    <DashboardSurface className='space-y-3 p-5'>
      <p className={muted}>Chat is read-only until the second increment.</p>
      <div className='flex items-center gap-3'>
        <input
          disabled
          aria-label='Message'
          placeholder='Write a message'
          className='min-w-0 flex-1 rounded-lg border border-[var(--pair-dashboard-border)] bg-transparent p-2'
        />
        <Button disabled>Send</Button>
      </div>
    </DashboardSurface>
  )
}

function Commands() {
  return (
    <DashboardSurface className='space-y-3 p-5'>
      <p className={muted}>Commands are unavailable until the second increment.</p>
      <div className='flex flex-wrap gap-3'>
        {['Resume', 'Restart', 'Stop'].map(action => (
          <Button key={action} variant='ghost' disabled>
            {action}
          </Button>
        ))}
      </div>
    </DashboardSurface>
  )
}

function Detail({ view, run }: { view: FleetView; run: RunDetail }) {
  const permissions = effectiveGrants(view, run.repo)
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
                content: (
                  <WorkflowTree
                    run={run}
                    select={setStep}
                    transcript={permissions.includes('transcript')}
                  />
                ),
              },
              ...(permissions.includes('control')
                ? [
                    { id: 'Chat', label: 'Chat', content: <Chat /> },
                    { id: 'Commands', label: 'Commands', content: <Commands /> },
                  ]
                : []),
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
  if (!allowed || run === null)
    return <p role='alert'>Run unavailable for this repository and instance.</p>
  if (!run) return <p role='status'>Loading run…</p>
  return <Detail key={run.instanceId} view={view} run={run} />
}
