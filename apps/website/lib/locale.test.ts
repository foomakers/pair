import { expect, it } from 'vitest'
import { localePath, isTranslation } from './locale'

// Prerelease requirement: language changes preserve the document and English URLs.
it.each([
  ['/docs/getting-started/quickstart', 'it', '/it/docs/getting-started/quickstart'],
  ['/fr/docs/guides/external-kb#team', 'es', '/es/docs/guides/external-kb#team'],
  ['/de/docs/whats-new', 'en', '/docs/whats-new'],
  ['/it', 'en', '/'],
  ['/', 'de', '/de'],
  ['https://github.com/foomakers/pair', 'fr', 'https://github.com/foomakers/pair'],
  ['/diagrams/example.svg', 'es', '/diagrams/example.svg'],
] as const)('routes %s to %s', (path, locale, expected) => {
  expect(localePath(path, locale)).toBe(expected)
})

it('rejects unknown locale prefixes and explicit English', () => {
  expect(['en', 'pt', 'it', 'es', 'fr', 'de'].filter(isTranslation)).toEqual([
    'it',
    'es',
    'fr',
    'de',
  ])
})
