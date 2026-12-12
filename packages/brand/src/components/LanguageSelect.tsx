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
          width='24'
          height='16'
          viewBox='0 0 30 20'
          className='shrink-0 rounded-[4px] bg-white shadow-sm ring-1 ring-black/10'>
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
      className={`absolute top-full z-50 mt-2 grid w-40 gap-0.5 rounded-2xl border border-slate-200 bg-pair-bg-light p-1.5 shadow-xl shadow-slate-900/10 dark:border-slate-700 dark:bg-pair-bg-dark sm:w-44 ${align === 'right' ? 'right-0' : 'left-0'}`}>
      {options.map(option => (
        <button
          key={option.code}
          type='button'
          aria-current={option.code === value ? 'true' : undefined}
          className='flex min-h-10 w-full items-center gap-2 rounded-xl px-2 text-left transition-colors hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-pair-blue aria-[current=true]:bg-blue-50 aria-[current=true]:font-semibold aria-[current=true]:text-blue-800 dark:hover:bg-slate-800 dark:aria-[current=true]:bg-blue-950 dark:aria-[current=true]:text-blue-200'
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
        className='flex h-10 cursor-pointer list-none items-center gap-2 rounded-xl border border-slate-200 bg-pair-bg-light pl-2.5 pr-2 text-sm font-medium shadow-sm transition-colors hover:border-pair-blue/40 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pair-blue group-open:border-pair-blue/50 dark:border-slate-700 dark:bg-pair-bg-dark dark:hover:border-pair-teal/60 dark:hover:bg-slate-800 dark:group-open:border-pair-teal/60 [&::-webkit-details-marker]:hidden'>
        <LanguageLabel option={selected} />
        <svg
          aria-hidden='true'
          viewBox='0 0 16 16'
          className='ml-0.5 size-4 shrink-0 text-slate-500 motion-safe:transition-transform group-open:rotate-180 dark:text-slate-400'>
          <path
            d='m4 6 4 4 4-4'
            fill='none'
            stroke='currentColor'
            strokeLinecap='round'
            strokeLinejoin='round'
            strokeWidth='1.5'
          />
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
