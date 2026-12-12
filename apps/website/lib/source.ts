import { docs, translations } from '@/.source'
import { loader } from 'fumadocs-core/source'
import { createMDXSource } from 'fumadocs-mdx'
import { languages } from './locale'

export const source = loader({
  baseUrl: '/docs',
  i18n: { defaultLanguage: 'en', languages: Object.keys(languages), hideLocale: 'default-locale' },
  source: createMDXSource([...docs.docs, ...translations.docs], docs.meta),
})
