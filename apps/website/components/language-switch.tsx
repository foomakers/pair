'use client'

import { LanguageSelect, type LanguageOption } from '@pair/brand'
import { languages, localePath, translations, type Locale } from '../lib/locale'

const labels = { en: 'Language', it: 'Lingua', es: 'Idioma', fr: 'Langue', de: 'Sprache' }

const options: readonly LanguageOption<Locale>[] = (['en', ...translations] as const).map(code => ({
  code,
  flag: code,
  label: languages[code],
}))

export function LanguageSwitch({
  locale,
  align = 'left',
  className = '',
}: {
  locale: Locale
  align?: 'left' | 'right'
  className?: string
}) {
  return (
    <LanguageSelect
      value={locale}
      options={options}
      label={labels[locale]}
      align={align}
      className={`ms-auto ${className}`}
      onChange={code => {
        const { pathname, search, hash } = window.location
        window.location.assign(localePath(pathname, code) + search + hash)
      }}
    />
  )
}
