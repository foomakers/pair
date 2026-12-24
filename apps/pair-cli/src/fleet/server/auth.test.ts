import { describe, expect, it } from 'vitest'
import { hashCredential } from './auth'

// #882 ADR-046 Credentials: the hub stores the SHA-256 hex of the credential
describe('hashCredential', () => {
  it('is the SHA-256 hex digest', () => {
    expect(hashCredential('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })
})
