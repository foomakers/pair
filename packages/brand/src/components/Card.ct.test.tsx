import { test, expect } from '../../playwright/a11y-fixture'
import { Card } from './Card'

test('renders children', async ({ mount }) => {
  const component = await mount(<Card>Hello card</Card>)
  await expect(component).toContainText('Hello card')
})

test('base class applied', async ({ mount }) => {
  const component = await mount(<Card>content</Card>)
  await expect(component).toHaveClass(/pair-card/)
})

test('glass variant', async ({ mount }) => {
  const component = await mount(<Card glass>glass</Card>)
  await expect(component).toHaveClass(/glass-effect/)
})

test('custom className', async ({ mount }) => {
  const component = await mount(<Card className='my-custom'>content</Card>)
  await expect(component).toHaveClass(/my-custom/)
})

test('glow variant', async ({ mount }) => {
  const component = await mount(<Card variant='glow'>glow</Card>)
  await expect(component).toHaveClass(/card-glow/)
  await expect(component).toHaveClass(/gradient-border/)
})

test.describe('a11y', () => {
  test('default variant a11y', async ({ mount, checkA11y }) => {
    await mount(<Card>Content</Card>)
    await checkA11y()
  })

  test('glow variant a11y', async ({ mount, checkA11y }) => {
    await mount(<Card variant='glow'>Glow</Card>)
    await checkA11y()
  })

  test('glass a11y', async ({ mount, checkA11y }) => {
    await mount(<Card glass>Glass</Card>)
    await checkA11y()
  })
})
