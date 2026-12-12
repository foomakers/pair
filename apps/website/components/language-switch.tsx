'use client'

import { usePathname } from 'next/navigation'
import { languages, localePath, type Locale } from '../lib/locale'

export function LanguageSwitch({ locale }: { locale: Locale }) {
  const path = usePathname()
  return (
    <select
      className='ms-auto rounded-lg border bg-transparent px-2 py-2 text-sm'
      aria-label={
        { en: 'Language', it: 'Lingua', es: 'Idioma', fr: 'Langue', de: 'Sprache' }[locale]
      }
      value={locale}
      onChange={event => {
        const url = localePath(path, event.target.value as Locale)
        window.location.assign(url + window.location.search + window.location.hash)
      }}>
      {Object.entries(languages).map(([code, name]) => (
        <option key={code} lang={code} value={code}>
          {name}
        </option>
      ))}
    </select>
  )
}
