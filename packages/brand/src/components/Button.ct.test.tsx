import { test, expect } from '../../playwright/a11y-fixture'
import { Button } from './Button'

test('renders text', async ({ mount }) => {
  const component = await mount(<Button>Click me</Button>)
  await expect(component).toContainText('Click me')
})

test('primary variant', async ({ mount }) => {
  const component = await mount(<Button variant='primary'>Primary</Button>)
  await expect(component).toHaveClass(/primary/)
})

test('secondary variant', async ({ mount }) => {
  const component = await mount(<Button variant='secondary'>Secondary</Button>)
  await expect(component).toHaveClass(/secondary/)
})

test('ghost variant', async ({ mount }) => {
  const component = await mount(<Button variant='ghost'>Ghost</Button>)
  await expect(component).toHaveClass(/ghost/)
})

test('click handler fires', async ({ mount }) => {
  let clicked = false
  const component = await mount(<Button onClick={() => (clicked = true)}>Click</Button>)
  await component.click()
  expect(clicked).toBe(true)
})

test('disabled state', async ({ mount }) => {
  const component = await mount(<Button disabled>Disabled</Button>)
  await expect(component).toBeDisabled()
})

test('anchor rendering with as="a"', async ({ mount }) => {
  const component = await mount(
    <Button as='a' href='https://example.com'>
      Link
    </Button>,
  )
  await expect(component).toContainText('Link')
  await expect(component).toHaveAttribute('href', 'https://example.com')
})

test('outline variant', async ({ mount }) => {
  const component = await mount(<Button variant='outline'>Outline</Button>)
  await expect(component).toHaveClass(/outline/)
})

test.describe('a11y', () => {
  test('primary variant a11y', async ({ mount, checkA11y }) => {
    await mount(<Button>Primary</Button>)
    await checkA11y()
  })

  test('secondary variant a11y', async ({ mount, checkA11y }) => {
    await mount(<Button variant='secondary'>Secondary</Button>)
    await checkA11y()
  })

  test('ghost variant a11y', async ({ mount, checkA11y }) => {
    await mount(<Button variant='ghost'>Ghost</Button>)
    await checkA11y()
  })

  test('outline variant a11y', async ({ mount, checkA11y }) => {
    await mount(<Button variant='outline'>Outline</Button>)
    await checkA11y()
  })

  test('as="a" a11y', async ({ mount, checkA11y }) => {
    await mount(
      <Button as='a' href='https://example.com'>
        Link
      </Button>,
    )
    await checkA11y()
  })

  test('disabled a11y', async ({ mount, checkA11y }) => {
    await mount(<Button disabled>Disabled</Button>)
    await checkA11y()
  })
})
