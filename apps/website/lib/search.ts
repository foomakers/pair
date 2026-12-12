import { createSearchAPI } from 'fumadocs-core/search/server'
import { source } from './source'
import type { Locale } from './locale'

// Fumadocs 14's combined static exporter enumerates a Map as an object.
// Export one advanced index per request so clients only download their language.
export function searchIndex(locale: Locale) {
  return createSearchAPI('advanced', {
    language: { en: 'english', it: 'italian', es: 'spanish', fr: 'french', de: 'german' }[locale],
    indexes: source.getPages(locale).map(({ url, data }) => ({
      id: url,
      url,
      title: data.title,
      description: data.description ?? '',
      structuredData: data.structuredData,
    })),
  })
}
