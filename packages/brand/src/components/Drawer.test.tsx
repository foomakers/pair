import '@testing-library/jest-dom/vitest'
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { Drawer } from '../index'

it('#881 AC6: exposes its trigger and keeps the drawer closed initially', () => {
  render(
    <Drawer title='Card 881' trigger='Inspect card'>
      Fleet brand kit
    </Drawer>,
  )

  expect(screen.getByRole('button', { name: 'Inspect card' })).toBeVisible()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})
