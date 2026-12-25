import { InMemoryFileSystemService } from '@pair/content-ops/test-utils/in-memory-fs'
import { describe, expect, it } from 'vitest'
import { loadEngineEnvironment, removedVariables } from './engine-environment'

const file = '/project/.pair/adoption/tech/engine-environment.json'
const load = (source?: string) =>
  loadEngineEnvironment(
    new InMemoryFileSystemService(
      source === undefined ? {} : { [file]: source },
      '/project',
      '/project',
    ),
    '/project',
  )
const rule = (declared: { allow?: string[]; deny?: string[] } = {}) =>
  load(JSON.stringify({ enabled: true, ...declared }))!

describe('removedVariables (#919)', () => {
  it.each([
    ['*_TOKEN', 'NPM_TOKEN'],
    ['*_SECRET', 'STRIPE_SECRET'],
    ['*_KEY', 'STRIPE_API_KEY'],
    ['*_PASSWORD', 'DB_PASSWORD'],
    ['a lowercase name', 'db_password'],
    ['an AWS credential', 'AWS_ACCESS_KEY_ID'],
    ['a Google Cloud credential', 'GOOGLE_APPLICATION_CREDENTIALS'],
    ['an Azure credential', 'AZURE_STORAGE_CONNECTION_STRING'],
  ])('AC1: removes %s by default', (_, name) => {
    expect(removedVariables([name], rule())).toEqual([name])
  })

  it('AC1: keeps variables that do not match, including names that only contain a pattern', () => {
    expect(removedVariables(['EDITOR', 'AWS_REGION', 'TOKEN_LIMIT', 'KEYBOARD'], rule())).toEqual(
      [],
    )
  })

  it.each([
    ['name', 'DATABASE_URL', ['DATABASE_URL']],
    ['pattern', 'ACME_*', ['ACME_HOST']],
  ])('AC1: removes a %s the project adds', (_, denied, removed) => {
    expect(
      removedVariables(['ACME_HOST', 'DATABASE_URL', 'EDITOR'], rule({ deny: [denied] })),
    ).toEqual(removed)
  })

  it.each([
    ['name', 'NPM_TOKEN', ['DB_PASSWORD', 'SLACK_TOKEN']],
    ['default pattern', '*_TOKEN', ['DB_PASSWORD']],
  ])('AC3: passes a %s the project allows', (_, allowed, removed) => {
    expect(
      removedVariables(['NPM_TOKEN', 'SLACK_TOKEN', 'DB_PASSWORD'], rule({ allow: [allowed] })),
    ).toEqual(removed)
  })

  it('an exact name wins over a pattern, and allow wins between two patterns', () => {
    const names = ['ACME_HOST', 'ACME_TOKEN', 'NPM_TOKEN']
    expect(
      removedVariables(names, rule({ allow: ['*_TOKEN'], deny: ['NPM_TOKEN', 'ACME_*'] })),
    ).toEqual(['ACME_HOST', 'NPM_TOKEN'])
  })

  it('AC7: GH_TOKEN and GITHUB_TOKEN pass until the project denies them', () => {
    const names = ['GH_TOKEN', 'GITHUB_TOKEN']
    expect(removedVariables(names, rule())).toEqual([])
    expect(removedVariables(names, rule({ deny: names }))).toEqual(names)
  })

  it('AC2: a variable the engine requires passes whatever the project denies', () => {
    expect(
      removedVariables(
        ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'PATH'],
        rule({ deny: ['ANTHROPIC_API_KEY', '*'] }),
        ['ANTHROPIC_API_KEY', 'PATH'],
      ),
    ).toEqual(['OPENAI_API_KEY'])
  })
})

describe('loadEngineEnvironment (#919)', () => {
  it.each([
    ['the file is absent', undefined],
    ['the protection is declared off', '{"enabled":false,"deny":["DATABASE_URL"]}'],
  ])('AC8: no rule when %s', (_, source) => {
    expect(load(source)).toBeUndefined()
  })

  it.each([
    ['malformed JSON', '{"enabled":true,"allow":[sentinel-value'],
    ['not an object', '["sentinel-value"]'],
    ['no enabled flag', '{"allow":["NPM_TOKEN"]}'],
    ['a non-boolean enabled flag', '{"enabled":"sentinel-value"}'],
    ['an unknown property', '{"enabled":true,"variables":{"NPM_TOKEN":"sentinel-value"}}'],
    ['a list that is not an array', '{"enabled":true,"allow":"sentinel-value"}'],
    ['a name with a value', '{"enabled":true,"allow":["NPM_TOKEN=sentinel-value"]}'],
    ['an entry that is not a string', '{"enabled":true,"deny":[{"NPM_TOKEN":"sentinel-value"}]}'],
    ['the same entry allowed and denied', '{"enabled":true,"allow":["A_KEY"],"deny":["A_KEY"]}'],
    ['an error while the protection is off', '{"enabled":false,"deny":["A=sentinel-value"]}'],
  ])('AC3: refuses %s, naming the file and never a value', (_, source) => {
    let message = ''
    try {
      load(source)
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toContain('.pair/adoption/tech/engine-environment.json')
    expect(message).not.toContain('sentinel-value')
  })
})
