import '@testing-library/jest-dom/vitest'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { StatusBadge } from '../index'

const states = [
  ['running', 'Running'],
  ['parked', 'Parked'],
  ['failed', 'Failed'],
  ['done', 'Done'],
  ['ok', 'OK'],
  ['skipped', 'Skipped'],
  ['pending', 'Pending'],
  ['blocked', 'Blocked'],
  ['needs-decision', 'Needs decision'],
  ['exhausted', 'Exhausted'],
  ['stale', 'Stale'],
  ['offline', 'Offline'],
] as const

describe('StatusBadge (#881 AC2)', () => {
  it.each(states)('labels the %s state', (state, label) => {
    render(<StatusBadge state={state} />)

    expect(screen.getByText(new RegExp(`^${label.replace(' ', '[- ]')}$`, 'i'))).toBeVisible()
  })

  it.each(['unrecognized-state', 'constructor'])('labels %s as unknown', state => {
    render(<StatusBadge state={state} />)

    expect(screen.getByText(/^unknown$/i)).toBeVisible()
  })
})
