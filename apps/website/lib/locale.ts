export const translations = ['it', 'es', 'fr', 'de'] as const
export type Translation = (typeof translations)[number]
export type Locale = 'en' | Translation
export const languages = {
  en: 'English',
  it: 'Italiano',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
}
export function isTranslation(value: string): value is Translation {
  return translations.some(locale => locale === value)
}

export function localePath(path: string, locale: Locale) {
  const base = path.replace(/^\/(it|es|fr|de)(?=\/|$)/, '') || '/'
  if (base !== '/' && !/^\/docs(?:[/?#]|$)/.test(base)) return path
  if (locale === 'en') return base
  return '/' + locale + (base === '/' ? '' : base)
}

export const homeLanguages = Object.fromEntries(
  (['en', ...translations] as const).map(locale => [locale, localePath('/', locale)]),
)

export const logoLabel = {
  en: 'pair logo',
  it: 'Logo di pair',
  es: 'Logotipo de pair',
  fr: 'Logo de pair',
  de: 'pair-Logo',
}
