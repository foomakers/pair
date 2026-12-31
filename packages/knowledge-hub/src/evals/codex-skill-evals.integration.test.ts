import { expect, it } from 'vitest'
import { chmod, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { execFile } from 'node:child_process'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { promisify } from 'node:util'
import { codexPermissionArguments, runCodex } from './codex-skill-evals'

it('closes stdin so the Codex process can finish', async () => {
  if (process.platform !== 'darwin') {
    await expect(runCodex(tmpdir(), 'prompt')).rejects.toThrow(/not verified/i)
    return
  }
  const root = await mkdtemp(join(tmpdir(), 'pair-eval-stdin-'))
  const oldPath = process.env.PATH
  try {
    const executable = join(root, 'codex')
    await writeFile(
      executable,
      '#!/usr/bin/env node\nprocess.stdin.resume(); process.stdin.on("end", () => { console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",phase:"final_answer",text:"done"}})); console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:1,output_tokens:1}})); });\n',
    )
    await chmod(executable, 0o755)
    process.env.PATH = `${root}${delimiter}${oldPath ?? ''}`
    expect(await runCodex(root, 'prompt')).toEqual({
      text: 'done',
      inputTokens: 1,
      outputTokens: 1,
    })
  } finally {
    if (oldPath === undefined) delete process.env.PATH
    else process.env.PATH = oldPath
    await rm(root, { recursive: true, force: true })
  }
})

it('allows the arm but denies reads of a sibling and writes in the arm', async () => {
  if (process.platform !== 'darwin') {
    await expect(runCodex(tmpdir(), 'prompt')).rejects.toThrow(/not verified/i)
    return
  }
  if (spawnSync('which', ['codex']).status !== 0) {
    await expect(runCodex(tmpdir(), 'prompt')).rejects.toMatchObject({ code: 'ENOENT' })
    return
  }
  const root = await mkdtemp(join(tmpdir(), 'pair-eval-arm-'))
  const outside = await mkdtemp(join(tmpdir(), 'pair-eval-outside-'))
  try {
    const arm = await realpath(root)
    const secret = await realpath(outside)
    await writeFile(join(arm, 'visible.txt'), 'visible')
    await writeFile(join(secret, 'hidden.txt'), 'hidden')
    await symlink(join(secret, 'hidden.txt'), join(arm, 'linked.txt'))
    const invoke = promisify(execFile)
    const args = ['sandbox', '-P', 'pair-eval', ...codexPermissionArguments(arm), '-C', arm]
    expect((await invoke('codex', [...args, '/bin/cat', join(arm, 'visible.txt')])).stdout).toBe(
      'visible',
    )
    expect(
      (await invoke('codex', [...args, process.execPath, '-e', 'process.stdout.write("node-ok")']))
        .stdout,
    ).toBe('node-ok')
    await expect(
      invoke('codex', [...args, '/bin/cat', join(secret, 'hidden.txt')]),
    ).rejects.toThrow()
    await expect(invoke('codex', [...args, '/bin/cat', join(arm, 'linked.txt')])).rejects.toThrow()
    await expect(
      invoke('codex', [...args, '/bin/cat', join(process.cwd(), 'package.json')]),
    ).rejects.toThrow()
    await expect(
      invoke('codex', [...args, '/usr/bin/touch', join(arm, 'new.txt')]),
    ).rejects.toThrow()
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

it('denies network connections from the evaluation sandbox', async () => {
  if (process.platform !== 'darwin') {
    await expect(runCodex(tmpdir(), 'prompt')).rejects.toThrow(/not verified/i)
    return
  }
  if (spawnSync('which', ['codex']).status !== 0) {
    await expect(runCodex(tmpdir(), 'prompt')).rejects.toMatchObject({ code: 'ENOENT' })
    return
  }
  const root = await mkdtemp(join(tmpdir(), 'pair-eval-network-'))
  const server = createServer()
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server address')
    const invoke = promisify(execFile)
    const arm = await realpath(root)
    const args = ['sandbox', '-P', 'pair-eval', ...codexPermissionArguments(arm), '-C', arm]
    await expect(
      invoke('codex', [...args, '/usr/bin/nc', '-z', '127.0.0.1', String(address.port)]),
    ).rejects.toThrow()
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve())),
    )
    await rm(root, { recursive: true, force: true })
  }
})
