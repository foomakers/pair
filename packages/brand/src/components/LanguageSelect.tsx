'use client'

import { useEffect, useRef } from 'react'

const flags = {
  en: (
    <>
      <path fill='#012169' d='M0 0h30v20H0z' />
      <path stroke='white' strokeWidth='4' d='M0 0l30 20M0 20L30 0' />
      <path
        fill='#c8102e'
        d='M0 0l15 10h-2.4L0 1.6ZM30 20L15 10h2.4L30 18.4ZM0 20l15-10h2.4L2.4 20ZM30 0L15 10h-2.4L27.6 0Z'
      />
      <path stroke='white' strokeWidth='7' d='M15 0v20M0 10h30' />
      <path stroke='#c8102e' strokeWidth='4' d='M15 0v20M0 10h30' />
    </>
  ),
  it: (
    <>
      <path fill='#009246' d='M0 0h10v20H0z' />
      <path fill='#ce2b37' d='M20 0h10v20H20z' />
    </>
  ),
  es: (
    <>
      <path fill='#aa151b' d='M0 0h30v20H0z' />
      <path fill='#f1bf00' d='M0 5h30v10H0z' />
    </>
  ),
  fr: (
    <>
      <path fill='#002654' d='M0 0h10v20H0z' />
      <path fill='#ed2939' d='M20 0h10v20H20z' />
    </>
  ),
  de: (
    <>
      <path fill='#ffce00' d='M0 0h30v20H0z' />
      <path fill='#d00' d='M0 0h30v13.33H0z' />
      <path fill='black' d='M0 0h30v6.67H0z' />
    </>
  ),
}

export interface LanguageOption<Code extends string = string> {
  code: Code
  label: string
  flag?: keyof typeof flags
}

export interface LanguageSelectProps<Code extends string> {
  options: readonly LanguageOption<Code>[]
  value: Code
  onChange: (code: Code) => void
  label: string
  align?: 'left' | 'right'
  className?: string
}

function LanguageLabel({ option }: { option: LanguageOption }) {
  return (
    <>
      {option.flag && (
        <svg
          aria-hidden='true'
          data-language-flag
          width='18'
          height='12'
          viewBox='0 0 30 20'
          className='shrink-0 rounded-sm bg-white ring-1 ring-black/10'>
          {flags[option.flag]}
        </svg>
      )}
      <span lang={option.code} className='truncate'>
        {option.label}
      </span>
    </>
  )
}

function useLanguageDisclosure() {
  const disclosure = useRef<HTMLDetailsElement>(null)
  const trigger = useRef<HTMLElement>(null)

  function closeAndFocus() {
    if (!disclosure.current?.open) return
    disclosure.current.open = false
    trigger.current?.focus()
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeAndFocus()
    }
    const closeOutside = (event: Event) => {
      const element = disclosure.current
      if (element?.open && !event.composedPath().includes(element)) element.open = false
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('focusin', closeOutside)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('focusin', closeOutside)
    }
  }, [])

  return { disclosure, trigger, closeAndFocus }
}

function LanguageOptions<Code extends string>({
  options,
  value,
  align,
  onSelect,
}: Pick<LanguageSelectProps<Code>, 'options' | 'value' | 'align'> & {
  onSelect: (code: Code) => void
}) {
  return (
    <div
      className={`absolute top-full z-50 mt-1 grid w-36 rounded-lg border border-slate-500/20 bg-[var(--language-picker-surface,var(--pair-bg))] p-1 shadow-md shadow-black/5 ${align === 'right' ? 'right-0' : 'left-0'}`}>
      {options.map(option => (
        <button
          key={option.code}
          type='button'
          aria-current={option.code === value ? 'true' : undefined}
          className='flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left transition-colors hover:bg-slate-500/10 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-pair-blue aria-[current=true]:font-semibold'
          onClick={() => onSelect(option.code)}>
          <LanguageLabel option={option} />
          {option.code === value && (
            <span
              aria-hidden='true'
              className='ml-auto mr-0.5 h-2.5 w-1.5 shrink-0 rotate-45 border-b-2 border-r-2 border-current'
            />
          )}
        </button>
      ))}
    </div>
  )
}

export function LanguageSelect<Code extends string>({
  options,
  value,
  onChange,
  label,
  align = 'left',
  className,
}: LanguageSelectProps<Code>) {
  const { disclosure, trigger, closeAndFocus } = useLanguageDisclosure()
  const selected = options.find(option => option.code === value)

  if (!selected) return null

  return (
    <details
      ref={disclosure}
      className={`group relative text-sm text-pair-text-light dark:text-pair-text-dark ${className ?? ''}`}>
      <summary
        ref={trigger}
        aria-label={`${label}: ${selected.label}`}
        title={`${label}: ${selected.label}`}
        className='grid size-9 cursor-pointer list-none place-items-center rounded-full transition-colors hover:bg-slate-500/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pair-blue group-open:bg-slate-500/10 [&::-webkit-details-marker]:hidden'>
        <svg
          aria-hidden='true'
          viewBox='0 0 24 24'
          className='size-[18px]'
          fill='none'
          stroke='currentColor'
          strokeWidth='1.5'>
          <circle cx='12' cy='12' r='9' />
          <ellipse cx='12' cy='12' rx='4' ry='9' />
          <path d='M3 12h18' />
        </svg>
      </summary>
      <LanguageOptions
        options={options}
        value={value}
        align={align}
        onSelect={code => {
          closeAndFocus()
          if (code !== value) onChange(code)
        }}
      />
    </details>
  )
}
