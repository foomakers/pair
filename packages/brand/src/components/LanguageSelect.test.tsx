import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import { LanguageSelect } from './LanguageSelect'

const options = [
  { code: 'en', label: 'English', flag: 'en' },
  { code: 'it', label: 'Italiano', flag: 'it' },
] as const

function setup(value = 'en') {
  const onChange = vi.fn()
  const view = render(
    <LanguageSelect options={options} value={value} onChange={onChange} label='Language' />,
  )
  const details = view.container.querySelector('details') as HTMLDetailsElement
  const summary = view.container.querySelector('summary') as HTMLElement
  return { ...view, onChange, details, summary }
}

describe('LanguageSelect', () => {
  it('names the trigger after the selected language', () => {
    expect(setup('it').summary.getAttribute('aria-label')).toBe('Language: Italiano')
  })

  it('renders nothing for an unknown value', () => {
    expect(setup('xx').container.querySelector('details')).toBeNull()
  })

  it('reports another language and closes', () => {
    const { details, getByText, onChange } = setup()
    details.open = true
    fireEvent.click(getByText('Italiano'))
    expect(onChange).toHaveBeenCalledWith('it')
    expect(details.open).toBe(false)
  })

  it('does not report the current language', () => {
    const { details, getByText, onChange } = setup()
    details.open = true
    fireEvent.click(getByText('English'))
    expect(onChange).not.toHaveBeenCalled()
    expect(details.open).toBe(false)
  })

  it('closes on Escape and on a click outside', () => {
    const { details } = setup()
    details.open = true
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(details.open).toBe(false)
    details.open = true
    fireEvent.pointerDown(document.body)
    expect(details.open).toBe(false)
  })
})
