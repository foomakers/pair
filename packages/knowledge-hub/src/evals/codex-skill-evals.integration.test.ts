import { expect, it } from 'vitest'
import { fileSystemService as fs } from '@pair/content-ops'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { execFile } from 'node:child_process'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { promisify } from 'node:util'
import {
  codexPermissionArguments,
  evaluateCodexSuite,
  prepareArms,
  runCodex,
} from './codex-skill-evals'

const { chmod, mkdir, realpath, rm, symlink, writeFile } = fs
const mkdtemp = async (prefix: string) => fs.mkdtempSync(prefix)

it.each(['plain text', '- summarize this change', 'review'])(
  'sends %s literally and closes stdin',
  async prompt => {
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
        `#!${process.execPath}
let text = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => { text += chunk })
process.stdin.on('end', () => {
  if (process.argv.at(-1) !== '-' || process.argv.includes(text)) process.exit(2)
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',phase:'final_answer',text}}))
  console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}}))
})
`,
      )
      await chmod(executable, 0o755)
      process.env.PATH = `${root}${delimiter}${oldPath ?? ''}`
      expect(await runCodex(root, prompt)).toEqual({
        text: prompt,
        inputTokens: 1,
        outputTokens: 1,
      })
    } finally {
      if (oldPath === undefined) delete process.env.PATH
      else process.env.PATH = oldPath
      await rm(root, { recursive: true, force: true })
    }
  },
)

// #924 R16: isolate the caller so an unhandled stdin error fails this test.
it('rejects with the CLI diagnostic when it exits before reading the prompt', async () => {
  if (process.platform !== 'darwin') {
    await expect(runCodex(tmpdir(), 'prompt')).rejects.toThrow(/not verified/i)
    return
  }
  const root = await mkdtemp(join(tmpdir(), 'pair-eval-early-exit-'))
  try {
    const executable = join(root, 'codex')
    await writeFile(executable, '#!/bin/sh\necho "unsupported option" >&2\nexit 2\n')
    await chmod(executable, 0o755)
    const caller = `
      const { runCodex } = require('./src/evals/codex-skill-evals')
      const assert = require('node:assert/strict')
      process.exitCode = 1
      runCodex(process.argv[1], 'x'.repeat(1024 * 1024)).catch(error => {
        assert.equal(error.code, 2)
        assert.equal(error.stderr, 'unsupported option\\n')
        process.exitCode = 0
      })
    `
    const result = spawnSync(
      process.execPath,
      ['-r', 'ts-node/register/transpile-only', '-e', caller, root],
      {
        cwd: join(__dirname, '../..'),
        env: { ...process.env, PATH: root },
        encoding: 'utf8',
      },
    )
    expect(result.status, result.stderr).toBe(0)
  } finally {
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
    // #924 R12: exercise Node 24's system configuration even on Homebrew Node.
    for (const flags of [[], ['--openssl-config=/System/Library/OpenSSL/openssl.cnf']]) {
      const command = [process.execPath, ...flags, '-e', 'process.stdout.write("node-ok")']
      expect((await invoke('codex', [...args, ...command])).stdout).toBe('node-ok')
    }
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

// #924: exercise both isolated arms, evidence and usage without a real model.
it('runs an offline Codex evaluation from fixtures to evidence', async () => {
  if (process.platform !== 'darwin') {
    await expect(runCodex(tmpdir(), 'prompt')).rejects.toThrow(/not verified/i)
    return
  }
  const root = await mkdtemp(join(tmpdir(), 'pair-eval-e2e-'))
  const originalPath = process.env.PATH
  try {
    const canonical = await realpath(root)
    const binary = join(canonical, 'codex')
    await writeFile(
      binary,
      `#!${process.execPath}\nconst path = require('node:path')\nconst text = path.basename(process.cwd()) === 'with' ? 'skill-ready' : 'baseline'\nconsole.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',phase:'final_answer',text}}))\nconsole.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:10,output_tokens:5}}))\n`,
    )
    await chmod(binary, 0o755)
    process.env.PATH = [canonical, originalPath].join(delimiter)
    const knowledge = join(canonical, 'knowledge')
    const skill = join(canonical, 'skill')
    const armRoot = join(canonical, 'arms')
    await Promise.all([mkdir(knowledge), mkdir(skill), mkdir(armRoot)])
    await writeFile(join(knowledge, 'guide.md'), 'guide')
    await writeFile(join(skill, 'SKILL.md'), 'skill')
    const arms = await prepareArms(armRoot, knowledge, skill)
    const evidence: string[] = []
    const result = await evaluateCodexSuite(
      {
        skill: 'sample',
        cases: [
          {
            id: 'case',
            kind: 'behavior',
            prompt: 'p',
            runs: 3,
            graders: [{ type: 'regex', pattern: '^skill-ready$', flags: '' }],
          },
        ],
      },
      arms,
      0.8,
      {
        invoke: runCodex,
        save: async (_id, observation) => {
          evidence.push(observation.arm)
        },
      },
    )
    expect(evidence).toEqual(['with', 'without', 'with', 'without', 'with', 'without'])
    expect(result.summary).toMatchObject({ cases: 1, passed: 1, passRate: 1, meanDelta: 1 })
    expect(result.usage).toEqual({ inputTokens: 60, outputTokens: 30 })
  } finally {
    process.env.PATH = originalPath
    await rm(root, { recursive: true, force: true })
  }
})
