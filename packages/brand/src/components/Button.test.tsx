import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import { Button } from './Button'
import { axe } from 'vitest-axe'

describe('Button', () => {
  it('renders children', () => {
    const { container } = render(<Button>Click me</Button>)
    expect(container.textContent).toContain('Click me')
  })

  it('renders primary variant by default', () => {
    const { container } = render(<Button>Test</Button>)
    const button = container.querySelector('button') as HTMLButtonElement
    expect(button.className).toContain('primary')
  })

  it('renders secondary variant', () => {
    const { container } = render(<Button variant='secondary'>Test</Button>)
    const button = container.querySelector('button') as HTMLButtonElement
    expect(button.className).toContain('secondary')
  })

  it('renders ghost variant', () => {
    const { container } = render(<Button variant='ghost'>Test</Button>)
    const button = container.querySelector('button') as HTMLButtonElement
    expect(button.className).toContain('ghost')
  })

  it('forwards custom className', () => {
    const { container } = render(<Button className='custom'>Test</Button>)
    const button = container.querySelector('button') as HTMLButtonElement
    expect(button.className).toContain('custom')
  })

  it('handles click events', () => {
    const handleClick = vi.fn()
    const { container } = render(<Button onClick={handleClick}>Click</Button>)
    const button = container.querySelector('button') as HTMLButtonElement
    fireEvent.click(button)
    expect(handleClick).toHaveBeenCalledTimes(1)
  })

  it('respects disabled state', () => {
    const handleClick = vi.fn()
    const { container } = render(
      <Button onClick={handleClick} disabled>
        Disabled
      </Button>,
    )
    const button = container.querySelector('button') as HTMLButtonElement
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    expect(handleClick).not.toHaveBeenCalled()
  })

  it('renders as anchor when as="a"', () => {
    const { container } = render(
      <Button as='a' href='https://example.com'>
        Link
      </Button>,
    )
    const anchor = container.querySelector('a') as HTMLAnchorElement
    expect(anchor).not.toBeNull()
    expect(anchor.tagName).toBe('A')
    expect(anchor.href).toContain('example.com')
    expect(container.querySelector('button')).toBeNull()
  })

  it('renders outline variant', () => {
    const { container } = render(<Button variant='outline'>Outline</Button>)
    const button = container.querySelector('button') as HTMLButtonElement
    expect(button.className).toContain('outline')
    expect(button.className).toContain('gradient-border')
  })

  it('propagates href to anchor', () => {
    const { container } = render(
      <Button as='a' href='/docs'>
        Docs
      </Button>,
    )
    const anchor = container.querySelector('a') as HTMLAnchorElement
    expect(anchor.getAttribute('href')).toBe('/docs')
  })
})

describe('Button.a11y', () => {
  const AXE_OPTS = { rules: { 'color-contrast': { enabled: false } } }

  describe('Button a11y', () => {
    it('primary variant has no violations', async () => {
      const { container } = render(<Button>Primary</Button>)
      expect(await axe(container, AXE_OPTS)).toHaveNoViolations()
    })

    it('secondary variant has no violations', async () => {
      const { container } = render(<Button variant='secondary'>Secondary</Button>)
      expect(await axe(container, AXE_OPTS)).toHaveNoViolations()
    })

    it('ghost variant has no violations', async () => {
      const { container } = render(<Button variant='ghost'>Ghost</Button>)
      expect(await axe(container, AXE_OPTS)).toHaveNoViolations()
    })

    it('outline variant has no violations', async () => {
      const { container } = render(<Button variant='outline'>Outline</Button>)
      expect(await axe(container, AXE_OPTS)).toHaveNoViolations()
    })

    it('as="a" has no violations', async () => {
      const { container } = render(
        <Button as='a' href='https://example.com'>
          Link
        </Button>,
      )
      expect(await axe(container, AXE_OPTS)).toHaveNoViolations()
    })

    it('disabled has no violations', async () => {
      const { container } = render(<Button disabled>Disabled</Button>)
      expect(await axe(container, AXE_OPTS)).toHaveNoViolations()
    })
  })
})
