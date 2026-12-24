import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { expect, it } from 'vitest'
import { DashboardSelect } from '../index'

function Filter() {
  const [value, setValue] = useState('all')

  return (
    <DashboardSelect
      label='Run status'
      options={[
        { value: 'all', label: 'All runs' },
        { value: 'failed', label: 'Failed' },
      ]}
      value={value}
      onChange={event => setValue(event.target.value)}
    />
  )
}

it('#881 AC6: reports the selection to a controlled caller', () => {
  render(<Filter />)

  const select = screen.getByRole('combobox', { name: 'Run status' })
  expect(select).toHaveValue('all')
  fireEvent.change(select, { target: { value: 'failed' } })
  expect(screen.getByRole('option', { name: 'Failed', selected: true })).toBeInTheDocument()
})
