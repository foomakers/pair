import '@testing-library/jest-dom/vitest'
import { render, screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { DataTable } from '../index'

it('#881 AC4: preserves column order and its data when rendering rows', () => {
  render(
    <DataTable
      caption='Runs'
      columns={[
        { id: 'run', header: 'Run' },
        { id: 'machine', header: 'Machine' },
      ]}
      rows={[{ id: 'verify', cells: ['Verify brand', 'builder-1'] }]}
    />,
  )

  const table = within(screen.getByRole('table', { name: 'Runs' }))
  expect(table.getAllByRole('columnheader').map(cell => cell.textContent)).toEqual([
    'Run',
    'Machine',
  ])
  expect(table.getAllByRole('cell').map(cell => cell.textContent)).toEqual([
    'Verify brand',
    'builder-1',
  ])
})
