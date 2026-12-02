import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { Card } from './Card'
import { axe } from 'vitest-axe'

describe('Card', () => {
  it('renders children', () => {
    const { container } = render(<Card>Test content</Card>)
    expect(container.textContent).toContain('Test content')
  })

  it('applies default styling classes', () => {
    const { container } = render(<Card>Content</Card>)
    const card = container.firstChild as HTMLElement
    expect(card.className).toContain('pair-card')
  })

  it('forwards custom className', () => {
    const { container } = render(<Card className='custom'>Content</Card>)
    const card = container.firstChild as HTMLElement
    expect(card.className).toContain('custom')
    expect(card.className).toContain('pair-card')
  })

  it('applies glass effect when glass prop is true', () => {
    const { container } = render(<Card glass>Content</Card>)
    const card = container.firstChild as HTMLElement
    expect(card.className).toContain('glass')
  })

  it('does not apply glass effect by default', () => {
    const { container } = render(<Card>Content</Card>)
    const card = container.firstChild as HTMLElement
    expect(card.className).not.toContain('glass')
  })

  it('applies card-glow and gradient-border classes for glow variant', () => {
    const { container } = render(<Card variant='glow'>Content</Card>)
    const card = container.firstChild as HTMLElement
    expect(card.className).toContain('card-glow')
    expect(card.className).toContain('gradient-border')
  })

  it('does not apply glow classes for default variant', () => {
    const { container } = render(<Card>Content</Card>)
    const card = container.firstChild as HTMLElement
    expect(card.className).not.toContain('card-glow')
    expect(card.className).not.toContain('gradient-border')
  })
})

describe('Card.a11y', () => {
  const AXE_OPTS = { rules: { 'color-contrast': { enabled: false } } }

  describe('Card a11y', () => {
    it('default variant has no violations', async () => {
      const { container } = render(<Card>Content</Card>)
      expect(await axe(container, AXE_OPTS)).toHaveNoViolations()
    })

    it('glow variant has no violations', async () => {
      const { container } = render(<Card variant='glow'>Glow</Card>)
      expect(await axe(container, AXE_OPTS)).toHaveNoViolations()
    })

    it('glass has no violations', async () => {
      const { container } = render(<Card glass>Glass</Card>)
      expect(await axe(container, AXE_OPTS)).toHaveNoViolations()
    })
  })
})
