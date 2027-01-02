import { afterEach, expect, it, vi } from 'vitest'
import { githubIdentity } from './github'

afterEach(() => vi.unstubAllGlobals())

// #892 T-3 / AC2. Do not map an ambiguous or incomplete GitHub account to a hub user.
it.each([
  { id: Number.MAX_SAFE_INTEGER + 1, login: 'octo' },
  { id: 42, login: '' },
])('rejects an invalid GitHub profile %j', async user => {
  vi.stubGlobal('fetch', async () => Response.json(user))
  await expect(githubIdentity('test-token')).rejects.toThrow()
})

// #892 / AC4. The guard needs to distinguish revocation from an upstream outage.
it('returns no identity on revocation and reports service failures separately', async () => {
  const github = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
  vi.stubGlobal('fetch', github)
  await expect(githubIdentity('test-token')).resolves.toBeUndefined()
  await expect(githubIdentity('test-token')).rejects.toThrow()
})
