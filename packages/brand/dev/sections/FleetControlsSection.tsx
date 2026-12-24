import { useState } from 'react'
import {
  DashboardSelect,
  DashboardSurface,
  DataTable,
  Drawer,
  Progress,
  SegmentedTabs,
  StatusBadge,
  TreeNode,
} from '$components'
import { Section } from './primitives'

const repositories = [
  { value: 'pair', label: 'Pair' },
  { value: 'examples', label: 'Examples' },
]

const states = [
  { value: 'all', label: 'All statuses' },
  { value: 'running', label: 'Running' },
  { value: 'done', label: 'Done' },
]

const cards = [
  { id: '881', repository: 'pair', title: 'Fleet brand kit', state: 'running', done: 3, total: 5 },
  { id: '882', repository: 'pair', title: 'Update the docs', state: 'done', done: 4, total: 4 },
  { id: '7', repository: 'examples', title: 'Check the sample', state: 'done', done: 2, total: 2 },
]

const columns = [
  { id: 'title', header: 'Card' },
  { id: 'state', header: 'Status' },
  { id: 'progress', header: 'Progress' },
  { id: 'action', header: 'Details' },
]

function FleetViews({ visible }: { visible: typeof cards }) {
  return (
    <SegmentedTabs
      label='Fleet views'
      tabs={[
        {
          id: 'cards',
          label: 'Cards',
          content: (
            <DataTable
              caption='Repository cards'
              columns={columns}
              empty='No matching cards'
              rows={visible.map(card => ({
                id: card.id,
                cells: [
                  card.title,
                  <StatusBadge key='status' state={card.state} />,
                  <Progress key='progress' done={card.done} total={card.total} />,
                  <Drawer key='drawer' title={card.title} trigger={`Inspect card #${card.id}`}>
                    <p>Card #{card.id}</p>
                    <StatusBadge state={card.state} />
                  </Drawer>,
                ],
              }))}
            />
          ),
        },
        {
          id: 'hierarchy',
          label: 'Hierarchy',
          content: visible.length ? (
            <ul>
              <TreeNode label='Repository cards'>
                {visible.map(card => (
                  <TreeNode key={card.id} label={card.title} />
                ))}
              </TreeNode>
            </ul>
          ) : (
            'No matching cards'
          ),
        },
      ]}
    />
  )
}

export function FleetControlsSection() {
  const [repository, setRepository] = useState('examples')
  const [state, setState] = useState('all')
  const visible = cards.filter(
    card => card.repository === repository && (state === 'all' || card.state === state),
  )

  return (
    <Section title='Fleet controls'>
      <DashboardSurface style={{ padding: '1rem' }}>
        <p style={{ color: 'var(--pair-text-muted)', marginBlockEnd: '1rem' }}>Sample data</p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', marginBlockEnd: '1rem' }}>
          <label>
            Repository{' '}
            <DashboardSelect
              label='Repository'
              variant='repository'
              options={repositories}
              value={repository}
              onChange={event => setRepository(event.target.value)}
            />
          </label>
          <label>
            Status{' '}
            <DashboardSelect
              label='Status'
              options={states}
              value={state}
              onChange={event => setState(event.target.value)}
            />
          </label>
        </div>
        <FleetViews visible={visible} />
      </DashboardSurface>
    </Section>
  )
}
