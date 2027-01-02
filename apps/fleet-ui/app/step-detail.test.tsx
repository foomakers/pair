import '@testing-library/jest-dom/vitest'
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { StepDetail } from './step-detail'

// #888 AC2 and approved design: completed step with no handoff evidence.
it('#888 shows minutes and explains a missing handoff for a completed step', () => {
  const run = {
    repo: 'foomakers/pair',
    runKey: 'rnr_laptop:implement-888',
    instanceId: 'inst_first',
    runnerId: 'rnr_laptop',
  }
  const attempt = { attempt: 1, state: 'ok', durationMs: 720_000 }
  render(<StepDetail run={run} step='review' attempt={attempt} max={undefined} />)
  const detail = screen.getByRole('listitem')
  expect.soft(detail).toHaveTextContent(/12\s*min/i)
  expect(detail).toHaveTextContent(/handoff.*(unavailable|not (provided|recorded|reported))/i)
})
