import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { SegmentedTabs } from '../index'

it('#881 AC6: selects the clicked segment and exposes its panel', () => {
  render(
    <SegmentedTabs
      label='Card details'
      tabs={[
        { id: 'summary', label: 'Summary', content: 'Card summary' },
        { id: 'runs', label: 'Runs', content: 'Linked runs' },
      ]}
    />,
  )

  expect(screen.getByRole('tabpanel', { name: 'Summary' })).toBeVisible()
  fireEvent.click(screen.getByRole('tab', { name: 'Runs' }))

  expect(screen.getByRole('tab', { selected: true })).toHaveAccessibleName('Runs')
  expect(screen.getByRole('tabpanel', { name: 'Runs' })).toHaveTextContent('Linked runs')
  expect(screen.queryByRole('tabpanel', { name: 'Summary' })).not.toBeInTheDocument()
})
