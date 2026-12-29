import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InMemoryFileSystemService } from '@pair/content-ops'
import { connectionFile } from '../../fleet/connection'
import { showStatus } from './status'

const connection = { hub: 'https://fleet.example.com', runnerId: 'rnr_1', credential: 's3cret' }
const boot = { hub: connection.hub, runnerId: 'rnr_1', bootId: 'boot_1' }
const lastAck = { seq: 12, at: '2026-12-24T10:00:40.000Z' }
const repos = [{ repo: 'foomakers/pair', path: '/work/pair' }]

// #884 AC5: `fleet status` reads the local files only
describe('showStatus', () => {
  let fs: InMemoryFileSystemService
  let output: string[]
  const write = (name: string, value: unknown) =>
    fs.writeFileSync(fs.resolve(connectionFile(fs), '..', name), JSON.stringify(value))
  const status = async (pid?: number) => {
    expect(await showStatus(fs, { json: true, pid })).toBe(0)
    return JSON.parse(output.join('\n'))
  }

  beforeEach(() => {
    fs = new InMemoryFileSystemService({}, '/work', '/work')
    output = []
    vi.spyOn(console, 'log').mockImplementation(line => void output.push(String(line)))
    write('connection.json', connection)
    write('repos.json', repos)
  })
  afterEach(() => void vi.restoreAllMocks())

  it('--json reports hub, runner, boot, process, last ack, outbox and repositories', async () => {
    write('state.json', { ...boot, status: 'online', lastAck })
    expect(await status(4242)).toEqual({
      hub: 'https://fleet.example.com',
      runnerId: 'rnr_1',
      bootId: 'boot_1',
      pid: 4242,
      status: 'online',
      detail: null,
      lastAck,
      outbox: 0,
      repos,
    })
  })

  it('text shows the same values and never the credential', async () => {
    write('state.json', { ...boot, status: 'degraded', detail: 'Cannot reach the hub', lastAck })
    expect(await showStatus(fs, { json: false, pid: 4242 })).toBe(0)
    const text = output.join('\n')
    for (const value of [
      'https://fleet.example.com',
      'rnr_1',
      'boot_1',
      '4242',
      'degraded',
      'Cannot reach the hub',
      '12',
      '2026-12-24T10:00:40.000Z',
      'foomakers/pair',
      '/work/pair',
    ])
      expect(text).toContain(value)
    expect(text).toMatch(/outbox\D*0/i)
    expect(text).not.toContain('s3cret')
  })

  it.each([
    { state: 'revoked', detail: 'the hub revoked the credential' },
    { state: 'rejected', detail: 'another Fleet process of this runner is active on the hub' },
    { state: 'stopped', detail: null },
  ])('keeps why the last process ended: $state', async ({ state, detail }) => {
    write('state.json', { ...boot, status: state, ...(detail && { detail }) })
    expect(await status()).toMatchObject({ pid: null, status: state, detail })
  })

  // Edge case: SIGKILL leaves the last live state behind.
  it('reports a process that died without a final state as stopped', async () => {
    write('state.json', { ...boot, status: 'online', lastAck })
    expect(await status()).toMatchObject({
      pid: null,
      status: 'stopped',
      detail: expect.stringMatching(/unexpectedly/),
      lastAck,
    })
  })

  it.each([
    ['before the first start', undefined],
    ['after connecting as another runner', { ...boot, runnerId: 'rnr_0', status: 'revoked' }],
  ])('is stopped without a boot %s', async (_n, state) => {
    if (state) write('state.json', state)
    expect(await status()).toMatchObject({
      runnerId: 'rnr_1',
      bootId: null,
      status: 'stopped',
      detail: null,
      lastAck: null,
    })
  })

  it('fails on a machine that is not connected and suggests `fleet connect`', async () => {
    fs.rmSync(connectionFile(fs))
    await expect(showStatus(fs, { json: true })).rejects.toThrow(/fleet connect/)
  })

  it('names the file when the repository list is not valid JSON', async () => {
    fs.writeFileSync(fs.resolve(connectionFile(fs), '../repos.json'), '[')
    await expect(showStatus(fs, { json: true })).rejects.toThrow(/repos\.json/)
  })
})
