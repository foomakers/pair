import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { Callout } from './Callout'
import { axe } from 'vitest-axe'

describe('Callout', () => {
  it('renders children', () => {
    const { container } = render(<Callout>Test content</Callout>)
    expect(container.textContent).toContain('Test content')
  })

  it('renders info type by default', () => {
    const { container } = render(<Callout>Content</Callout>)
    const callout = container.firstChild as HTMLElement
    expect(callout.className).toContain('info')
  })

  it('renders warning type', () => {
    const { container } = render(<Callout type='warning'>Warning</Callout>)
    const callout = container.firstChild as HTMLElement
    expect(callout.className).toContain('warning')
  })

  it('renders tip type', () => {
    const { container } = render(<Callout type='tip'>Tip</Callout>)
    const callout = container.firstChild as HTMLElement
    expect(callout.className).toContain('tip')
  })

  it('renders title when provided', () => {
    const { container } = render(<Callout title='Important'>Content</Callout>)
    expect(container.textContent).toContain('Important')
  })

  it('renders without title', () => {
    const { container } = render(<Callout>Content only</Callout>)
    const callout = container.firstChild as HTMLElement
    expect(callout).toBeTruthy()
  })

  it('forwards custom className', () => {
    const { container } = render(<Callout className='custom'>Content</Callout>)
    const callout = container.firstChild as HTMLElement
    expect(callout.className).toContain('custom')
  })
})

describe('Callout.a11y', () => {
  const AXE_OPTS = { rules: { 'color-contrast': { enabled: false } } }

  describe('Callout a11y', () => {
    it('info type has no violations', async () => {
      const { container } = render(<Callout type='info'>Info message</Callout>)
      expect(await axe(container, AXE_OPTS)).toHaveNoViolations()
    })

    it('warning type has no violations', async () => {
      const { container } = render(<Callout type='warning'>Warning message</Callout>)
      expect(await axe(container, AXE_OPTS)).toHaveNoViolations()
    })

    it('tip type has no violations', async () => {
      const { container } = render(<Callout type='tip'>Tip message</Callout>)
      expect(await axe(container, AXE_OPTS)).toHaveNoViolations()
    })

    it('with title has no violations', async () => {
      const { container } = render(<Callout title='Note'>Content with title</Callout>)
      expect(await axe(container, AXE_OPTS)).toHaveNoViolations()
    })
  })
})
