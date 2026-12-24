import '@testing-library/jest-dom/vitest'
import { render, screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { DashboardSurface } from '../index'

it('#881 AC6: exposes the named dashboard region and its content', () => {
  render(
    <DashboardSurface role='region' aria-label='Fleet'>
      <h2>Recent runs</h2>
    </DashboardSurface>,
  )

  const region = screen.getByRole('region', { name: 'Fleet' })
  expect(within(region).getByRole('heading', { name: 'Recent runs' })).toBeVisible()
})
