import '@testing-library/jest-dom/vitest'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Progress } from '../index'

describe('Progress (#881 AC3)', () => {
  it.each([
    { done: 3, total: 8, value: 3 },
    { done: 2, total: 0, value: 0 },
  ])('exposes the range for $done completed out of $total', ({ done, total, value }) => {
    render(<Progress done={done} total={total} />)

    const bar = screen.getByRole('progressbar')
    expect(bar).toHaveAttribute('aria-valuenow', String(value))
    expect(bar).toHaveAttribute('aria-valuemax', String(total))
  })
})
