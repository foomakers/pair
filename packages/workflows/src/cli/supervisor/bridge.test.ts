import { stat } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { dirname } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { expect, it, vi } from 'vitest'
import { createDirectiveHandler, createSupervisorEndpoint } from './mcp'

// #737 AC-3 / ADR-038: actual MCP stdio forwards to the host-owned IPC endpoint.
it('forwards MCP tools through stdio and IPC, enforcing host guardrails', async () => {
  const apply = vi.fn(async () => {})
  const append = vi.fn(async () => {})
  const endpoint = await createSupervisorEndpoint(
    createDirectiveHandler({ stepKind: 'review', budget: 2, apply, append }),
  )
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      '-r',
      require.resolve('ts-node/register/transpile-only'),
      '-e',
      `require('./src/cli/supervisor/mcp').runSupervisorBridge(process.argv[1], process.argv[2])`,
      endpoint.path,
      endpoint.capability,
    ],
    cwd: process.cwd(),
    stderr: 'pipe',
  })
  const client = new Client({ name: 'test', version: '1' })
  try {
    await client.connect(transport)
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual([
      'retry',
      'continue',
      'wait',
      'kill',
      'park',
      'ask-human',
    ])
    expect(
      (await client.callTool({ name: 'continue', arguments: { note: 'skip' } })).content,
    ).toEqual([{ type: 'text', text: 'refused: protected step' }])
    expect(
      (await client.callTool({ name: 'retry', arguments: { note: 'retry' } })).content,
    ).toEqual([{ type: 'text', text: 'applied' }])
    expect(apply).toHaveBeenCalledOnce()
    expect(apply).toHaveBeenCalledWith({ do: 'retry', note: 'retry' })
    expect(append).toHaveBeenCalledTimes(2)
  } finally {
    await client.close()
    await endpoint.close()
  }
})

// ADR-038: endpoint is private, authenticated and removed at intervention end.
it('rejects an unauthenticated socket and removes the endpoint on close', async () => {
  const handle = vi.fn(async () => 'applied')
  const endpoint = await createSupervisorEndpoint(handle)
  expect((await stat(dirname(endpoint.path))).mode & 0o777).toBe(0o700)
  expect((await stat(endpoint.path)).mode & 0o777).toBe(0o600)
  const socket = createConnection(endpoint.path)
  socket.resume()
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject)
      socket.once('connect', () =>
        socket.write(
          `${JSON.stringify({ capability: 'wrong', name: 'retry', input: { note: 'x' } })}\n`,
        ),
      )
      socket.once('close', () => resolve())
    })
    expect(handle).not.toHaveBeenCalled()
  } finally {
    socket.destroy()
    await endpoint.close()
  }
  await expect(stat(endpoint.path)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(stat(dirname(endpoint.path))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('refuses a tool call when its intervention endpoint has closed', async () => {
  const endpoint = await createSupervisorEndpoint(async () => 'applied')
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      '-r',
      require.resolve('ts-node/register/transpile-only'),
      '-e',
      `require('./src/cli/supervisor/mcp').runSupervisorBridge(process.argv[1], process.argv[2])`,
      endpoint.path,
      endpoint.capability,
    ],
    cwd: process.cwd(),
    stderr: 'pipe',
  })
  const client = new Client({ name: 'test', version: '1' })
  try {
    await client.connect(transport)
    await endpoint.close()
    const result = await client.callTool({ name: 'retry', arguments: { note: 'late' } })
    expect(result.content).toEqual([{ type: 'text', text: expect.stringMatching(/^refused: .+/) }])
  } finally {
    await client.close()
  }
})
