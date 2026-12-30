import { describe, it, expect, afterEach, vi } from 'vitest'
import { writeFileSync, mkdtempSync, readFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { spawnIteration } from './spawn'
import { ENGINES } from './engines'
import { withRunAgentRunner } from './run-context'
import { spawnSync } from 'node:child_process'
import { fileSystemService as disk } from '@pair/content-ops'

const spawned = vi.hoisted(() => ({
  child: undefined as import('node:child_process').ChildProcess | undefined,
}))
vi.mock('child_process', async importOriginal => {
  const original = await importOriginal<typeof import('node:child_process')>()
  return {
    ...original,
    spawn: (...args: Parameters<typeof original.spawn>) => {
      const child = original.spawn(...args)
      spawned.child = child
      return child
    },
  }
})

describe('spawnIteration — a real child process emitting fixture JSONL', () => {
  /** A stub "engine": a node script that prints a recorded stream and exits. */
  function stubEngine(script: string) {
    const dir = mkdtempSync(join(tmpdir(), 'pair-run-'))
    const file = join(dir, 'engine.js')
    writeFileSync(file, script)
    return { dir, file }
  }

  it('#617 AC-4: runner command and args stay literal without a shell', async () => {
    const { dir, file } = stubEngine(
      `require('fs').writeFileSync(process.argv[2], process.argv[3]); process.stdout.write(JSON.stringify({type:'result',subtype:'success'})+'\\n')`,
    )
    const output = join(dir, 'argv.txt')
    const marker = join(dir, 'injected')
    const literal = `; touch ${marker} #`
    const resolved = withRunAgentRunner(
      { engine: ENGINES.claude, source: 'schema default', commandLine: 'claude' },
      {
        run: { agents: { claude: { command: process.execPath, args: [file, output, literal] } } },
      } as never,
    )
    const result = await spawnIteration({
      engine: resolved.engine,
      promptText: 'go',
      cwd: dir,
      autonomyArgs: [],
      timeoutSeconds: 10,
    })
    expect(result.outcome).toBe('success')
    expect(readFileSync(output, 'utf8')).toBe(literal)
    expect(existsSync(marker)).toBe(false)
  })

  it('reads the outcome from the stream of a fresh process', async () => {
    const { dir, file } = stubEngine(
      `process.stdout.write(JSON.stringify({type:'result',subtype:'success'}) + '\\n')`,
    )

    const onStarted = vi.fn()
    const result = await spawnIteration({
      engine: { ...ENGINES.claude, command: process.execPath, headlessArgs: [file] },
      promptText: 'go',
      cwd: dir,
      autonomyArgs: [],
      timeoutSeconds: 30,
      onStarted,
    })

    expect(result.outcome).toBe('success')
    expect(onStarted).toHaveBeenCalledOnce()
  })

  const platformCases = ['darwin', 'linux'] as const
  it.each(platformCases)(
    'relays the engine stderr through console.log on %s, so live card rows are never overwritten',
    async () => {
      const { dir, file } = stubEngine(
        `process.stderr.write('engine warning\\n'); process.stdout.write(JSON.stringify({type:'result',subtype:'success'})+'\\n')`,
      )
      const logged: string[] = []
      const log = console.log
      console.log = (line: string) => void logged.push(line)
      try {
        await spawnIteration({
          engine: { ...ENGINES.claude, command: process.execPath, headlessArgs: [file] },
          promptText: 'go',
          cwd: dir,
          autonomyArgs: [],
          timeoutSeconds: 30,
        })
      } finally {
        console.log = log
      }
      expect(logged).toContain('engine warning')
    },
  )

  it('fails an iteration whose process exits 0 with no terminal event (AC7)', async () => {
    const { dir, file } = stubEngine(
      `process.stdout.write('{"type":"system"}\\n'); process.exit(0)`,
    )

    const result = await spawnIteration({
      engine: { ...ENGINES.claude, command: process.execPath, headlessArgs: [file] },
      promptText: 'go',
      cwd: dir,
      autonomyArgs: [],
      timeoutSeconds: 30,
    })

    expect(result.outcome).toBe('failed')
    expect(result.detail).toContain('no terminal event')
  })

  it('does not hang on a process that waits for input — stdin is closed', async () => {
    // Reading stdin gets EOF immediately, so the stub reaches its terminal event.
    const { dir, file } = stubEngine(
      `let data='';process.stdin.on('data',c=>data+=c);process.stdin.on('end',()=>{process.stdout.write(JSON.stringify({type:'result',subtype:'success'})+'\\n')});process.stdin.resume()`,
    )

    const result = await spawnIteration({
      engine: { ...ENGINES.claude, command: process.execPath, headlessArgs: [file] },
      promptText: 'go',
      cwd: dir,
      autonomyArgs: [],
      timeoutSeconds: 30,
    })

    expect(result.outcome).toBe('success')
  })

  it('bounds an iteration that hangs, and the bounded iteration fails', async () => {
    const { dir, file } = stubEngine(`setTimeout(() => {}, 60000)`)

    const result = await spawnIteration({
      engine: { ...ENGINES.claude, command: process.execPath, headlessArgs: [file] },
      promptText: 'go',
      cwd: dir,
      autonomyArgs: [],
      timeoutSeconds: 1,
    })

    expect(result.outcome).toBe('failed')
  }, 20000)
})

describe('spawnIteration — a stalled stage is named as one (US-506 T-8, AC12)', () => {
  it('an iteration stopped by its time bound reports `stalled`, distinguishable from a stream that simply ended without a terminal event', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pair-run-'))
    const hang = join(dir, 'engine.js')
    writeFileSync(hang, `setTimeout(() => {}, 60000)`)
    const stalled = await spawnIteration({
      engine: { ...ENGINES.claude, command: process.execPath, headlessArgs: [hang] },
      promptText: 'go',
      cwd: dir,
      autonomyArgs: [],
      timeoutSeconds: 1,
    })
    expect(stalled).toMatchObject({ outcome: 'failed', stalled: true })
    expect(stalled.detail).toMatch(/^stalled: no terminal event within 1s/)

    const ended = join(dir, 'ended.js')
    writeFileSync(ended, `process.stdout.write('{"type":"system"}\\n'); process.exit(0)`)
    const noEvent = await spawnIteration({
      engine: { ...ENGINES.claude, command: process.execPath, headlessArgs: [ended] },
      promptText: 'go',
      cwd: dir,
      autonomyArgs: [],
      timeoutSeconds: 30,
    })
    expect(noEvent.stalled).toBeUndefined()
  }, 20000)
})

describe('spawnIteration — the stall is classified the same on every CI platform (US-506 T-8)', () => {
  it.each([{ platform: 'darwin' }, { platform: 'linux' }] as const)(
    'with process.platform injected as $platform, a time-bound stop is `stalled`',
    async ({ platform }) => {
      const original = Object.getOwnPropertyDescriptor(process, 'platform')!
      Object.defineProperty(process, 'platform', { ...original, value: platform })
      try {
        const dir = mkdtempSync(join(tmpdir(), 'pair-run-'))
        const hang = join(dir, 'engine.js')
        writeFileSync(hang, `setTimeout(() => {}, 60000)`)
        const result = await spawnIteration({
          engine: { ...ENGINES.claude, command: process.execPath, headlessArgs: [hang] },
          promptText: 'go',
          cwd: dir,
          autonomyArgs: [],
          timeoutSeconds: 1,
        })
        expect(result).toMatchObject({ outcome: 'failed', stalled: true })
      } finally {
        Object.defineProperty(process, 'platform', original)
      }
    },
    20000,
  )
})

describe('spawnIteration — idle timeout, not a wall-clock kill (US-573 AC5)', () => {
  const stub = (script: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'pair-run-'))
    const file = join(dir, 'engine.js')
    writeFileSync(file, script)
    return {
      engine: { ...ENGINES.claude, command: process.execPath, headlessArgs: [file] },
      cwd: dir,
    }
  }

  it('settles after idle expiry when the engine ignores SIGTERM', async () => {
    const { engine, cwd } = stub(
      `require('fs').writeFileSync('pid', String(process.pid));process.on('SIGTERM',()=>{});setInterval(()=>{},1000)`,
    )
    const run = spawnIteration({
      engine,
      cwd,
      promptText: 'go',
      autonomyArgs: [],
      idleTimeoutSeconds: 1,
    })
    let guard: ReturnType<typeof setTimeout> | undefined
    try {
      const result = await Promise.race([
        run,
        new Promise<never>((_, reject) => {
          guard = setTimeout(() => reject(new Error('did not settle')), 8000)
        }),
      ])
      expect(result).toMatchObject({ outcome: 'failed', cause: 'timed-out', stalled: true })
    } finally {
      clearTimeout(guard)
      const pid = join(cwd, 'pid')
      if (existsSync(pid)) {
        try {
          process.kill(Number(readFileSync(pid, 'utf8')), 'SIGKILL')
        } catch {
          /* already exited */
        }
      }
      await run
    }
  }, 12000)

  it('settles after idle expiry when a descendant keeps the output pipes open', async () => {
    const { engine, cwd } = stub(
      `const c=require('child_process').spawn(process.execPath,['-e','require("fs").writeFileSync("pid",String(process.pid));setInterval(()=>{},1000)'],{stdio:'inherit'});setInterval(()=>{},1000)`,
    )
    try {
      const result = await Promise.race([
        spawnIteration({ engine, cwd, promptText: 'go', autonomyArgs: [], idleTimeoutSeconds: 1 }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('did not settle')), 8000).unref(),
        ),
      ])
      expect(result).toMatchObject({ outcome: 'failed', cause: 'timed-out', stalled: true })
    } finally {
      const pid = join(cwd, 'pid')
      if (existsSync(pid)) {
        try {
          process.kill(Number(readFileSync(pid, 'utf8')), 'SIGKILL')
        } catch {
          /* already exited */
        }
      }
    }
  }, 12000)

  it('a terminal success arriving after idle expiry stays a timeout', async () => {
    const { engine, cwd } = stub(
      `process.on('SIGTERM',()=>{});setTimeout(()=>{process.stdout.write(JSON.stringify({type:'result',subtype:'success'})+'\\n');process.exit(0)},2000)`,
    )
    const result = await spawnIteration({
      engine,
      cwd,
      promptText: 'go',
      autonomyArgs: [],
      idleTimeoutSeconds: 1,
    })
    expect(result).toMatchObject({ outcome: 'failed', cause: 'timed-out', stalled: true })
  }, 12000)

  it('an engine that keeps emitting events outlives the idle bound: every event resets the timer', async () => {
    const { engine, cwd } = stub(
      `let n=0;const t=setInterval(()=>{process.stdout.write(JSON.stringify({type:'system',n:n++})+'\\n');if(n===8){clearInterval(t);process.stdout.write(JSON.stringify({type:'result',subtype:'success'})+'\\n')}},300)`,
    )
    const result = await spawnIteration({
      engine,
      cwd,
      promptText: 'go',
      autonomyArgs: [],
      idleTimeoutSeconds: 1,
    })
    expect(result.outcome).toBe('success')
  }, 20000)

  it('silence past the idle bound stops the engine and names the last card/stage', async () => {
    const line = JSON.stringify({
      type: 'system',
      text: 'PAIR_EVENT {"event":"stage","card":"ENG-7","stage":"implement"}',
    })
    const { engine, cwd } = stub(
      `process.stdout.write(${JSON.stringify(line)}+'\\n');setTimeout(()=>{},60000)`,
    )
    const result = await spawnIteration({
      engine,
      cwd,
      promptText: 'go',
      autonomyArgs: [],
      idleTimeoutSeconds: 1,
    })
    expect(result).toMatchObject({ outcome: 'failed', cause: 'timed-out', stalled: true })
    expect(result.detail).toBe('timed out (idle) at ENG-7/implement: no engine event for 1s')
  }, 20000)

  it('the total cap applies only when given, and is reported as a timeout too', async () => {
    const { engine, cwd } = stub(
      `setInterval(()=>process.stdout.write('{"type":"system"}\\n'),200)`,
    )
    const result = await spawnIteration({
      engine,
      cwd,
      promptText: 'go',
      autonomyArgs: [],
      idleTimeoutSeconds: 5,
      timeoutSeconds: 1,
    })
    expect(result).toMatchObject({ outcome: 'failed', cause: 'timed-out', stalled: true })
  }, 20000)
})

describe('spawnIteration — engine env (US-573 AC7)', () => {
  const envProbe = (engine: typeof ENGINES.claude, script: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'pair-run-'))
    const file = join(dir, 'engine.js')
    writeFileSync(file, script)
    return spawnIteration({
      engine: { ...engine, command: process.execPath, headlessArgs: [file] },
      cwd: dir,
      promptText: 'go',
      autonomyArgs: [],
    })
  }

  it('claude runs with CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0', async () => {
    expect(ENGINES.claude.env).toEqual({ CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: '0' })
    const result = await envProbe(
      ENGINES.claude,
      `process.stdout.write(JSON.stringify({type:'result',subtype:process.env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS==='0'?'success':'missing'})+'\\n')`,
    )
    expect(result.outcome).toBe('success')
  })
})

describe('spawnIteration — filtered engine environment (#919)', () => {
  afterEach(() => vi.unstubAllEnvs())

  const rule = { allow: [], deny: [] }
  /** The environment a real child process received, as `[name, value]` entries. */
  async function received(
    engine: (typeof ENGINES)[keyof typeof ENGINES],
    environment?: { allow: string[]; deny: string[] },
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'pair-run-'))
    const output = join(dir, 'env.json')
    const file = join(dir, 'engine.js')
    writeFileSync(
      file,
      `require('fs').writeFileSync(${JSON.stringify(output)}, JSON.stringify(process.env))`,
    )
    await spawnIteration({
      engine: { ...engine, command: process.execPath, headlessArgs: [file] },
      cwd: dir,
      promptText: 'go',
      autonomyArgs: [],
      diagnoseProcess: true,
      ...(environment && { environment }),
    })
    return JSON.parse(readFileSync(output, 'utf8')) as Record<string, string>
  }

  it.each([
    ['claude', ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']],
    ['codex', ['CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'OPENAI_API_KEY']],
    [
      'pi',
      [
        'ANTHROPIC_API_KEY',
        'ANTHROPIC_AUTH_TOKEN',
        'ANTHROPIC_OAUTH_TOKEN',
        'COPILOT_GITHUB_TOKEN',
        'GEMINI_API_KEY',
        'MOONSHOT_API_KEY',
        'OPENAI_API_KEY',
        'OPENROUTER_API_KEY',
      ],
    ],
    ['opencode', ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENCODE_API_KEY', 'GEMINI_API_KEY']],
  ] as const)(
    'AC1, AC2: %s keeps its authentication, PATH, HOME and own env, and loses secrets',
    async (id, authentication) => {
      for (const name of [...authentication, 'EDITOR', 'NPM_TOKEN', 'AWS_ACCESS_KEY_ID'])
        vi.stubEnv(name, 'stub')

      const env = await received(ENGINES[id], rule)

      expect(Object.keys(env)).toEqual(
        expect.arrayContaining([...authentication, 'PATH', 'HOME', 'EDITOR']),
      )
      expect(env).toMatchObject(ENGINES[id].env ?? {})
      expect(env).not.toHaveProperty('NPM_TOKEN')
      expect(env).not.toHaveProperty('AWS_ACCESS_KEY_ID')
    },
  )

  it("AC1: an engine does not receive another engine's authentication", async () => {
    vi.stubEnv('OPENAI_API_KEY', 'stub')
    expect(await received(ENGINES.claude, rule)).not.toHaveProperty('OPENAI_API_KEY')
  })

  it.each([
    ['inherited', 'CODEX_HOME'],
    ['isolated', 'PAIR_CODEX_HOME'],
  ])(
    'AC2: codex keeps an %s CODEX_HOME, PATH and HOME when the project denies *',
    async (_, from) => {
      const home = mkdtempSync(join(tmpdir(), 'pair-codex-'))
      writeFileSync(join(home, 'auth.json'), '{}')
      vi.stubEnv(from, home)
      vi.stubEnv('EDITOR', 'vi')

      const env = await received(ENGINES.codex, { allow: [], deny: ['*'] })

      expect(env).toMatchObject({
        CODEX_HOME: home,
        PATH: process.env['PATH'],
        HOME: process.env['HOME'],
      })
      expect(env).not.toHaveProperty('EDITOR')
    },
  )

  it('AC8: without a rule the engine receives the whole driver environment', async () => {
    vi.stubEnv('NPM_TOKEN', 'stub')
    expect(await received(ENGINES.pi)).toMatchObject(process.env)
  })
})

describe('spawnIteration — the run max fix rounds reaches the claude live stages (r2-6, fix-max-wiring)', () => {
  it('r2-6-w5: a stub claude streaming the recorded fixture with maxFixRounds 10 renders fix 1/10', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pair-run-'))
    const file = join(dir, 'engine.js')
    const fixture = join(__dirname, '__fixtures__', 'claude-live-workflow-progress.jsonl')
    writeFileSync(
      file,
      `process.stdout.write(require('fs').readFileSync(${JSON.stringify(fixture)}, 'utf-8'))`,
    )
    const stages: string[] = []
    const input = {
      engine: { ...ENGINES.claude, command: process.execPath, headlessArgs: [file] },
      promptText: 'go',
      cwd: dir,
      autonomyArgs: [],
      timeoutSeconds: 30,
      maxFixRounds: 10,
      onRunEvent: (e: { card?: string; event: string; stage?: string }) => {
        if (e.card === '573' && e.event === 'stage') stages.push(e.stage!)
      },
    }
    await spawnIteration(input)
    expect(stages).toContain('fix 1/10')
    expect(stages).not.toContain('fix 1/?')
  })
})

describe('US-623 AC3 — codex result channel (--output-last-message)', () => {
  const codexStub = (body: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'pair-run-'))
    const file = join(dir, 'engine.js')
    writeFileSync(
      file,
      `const a=process.argv;const i=a.indexOf('--output-last-message');const p=i<0?'/dev/null':a[i+1];${body}
const out=m=>process.stdout.write(JSON.stringify(m)+'\\n');
out({type:'item.completed',item:{type:'agent_message',text:'done, no json here'}});out({type:'turn.completed',usage:{}})`,
    )
    return { dir, file }
  }
  const run = (dir: string, file: string) =>
    spawnIteration({
      engine: { ...ENGINES.codex, command: process.execPath, headlessArgs: [file] },
      promptText: 'go',
      cwd: dir,
      autonomyArgs: [],
      timeoutSeconds: 30,
      shouldFinalizeLastMessage: result => result.final === undefined,
    })

  it('reads the final result from the channel file when the last stream message is not the result JSON', async () => {
    const { dir, file } = codexStub(
      `require('fs').writeFileSync(p, '{"status":"ok","branch":"b"}')`,
    )
    const result = await run(dir, file)
    expect(result.outcome).toBe('success')
    expect(result.final).toMatchObject({ status: 'ok' })
  })

  it('no JSON in the stream nor the channel ⇒ a typed failure, no silent success', async () => {
    const { dir, file } = codexStub(`require('fs').writeFileSync(p, 'prose only')`)
    const result = await run(dir, file)
    expect(result.final).toBeUndefined()
    expect(result.detail).toMatch(/no parseable result/)
  })
})

describe('US-623 AC8 — opt-in isolated codex home (PAIR_CODEX_HOME)', () => {
  const stub = () => {
    const dir = mkdtempSync(join(tmpdir(), 'pair-run-'))
    const file = join(dir, 'engine.js')
    writeFileSync(
      file,
      `const o=m=>process.stdout.write(JSON.stringify(m)+'\\n');o({type:'item.completed',item:{type:'agent_message',text:'{"status":"ok","reason":"'+process.env.CODEX_HOME+'"}'}});o({type:'turn.completed',usage:{}})`,
    )
    return { dir, file }
  }
  const run = (dir: string, file: string) =>
    spawnIteration({
      engine: { ...ENGINES.codex, command: process.execPath, headlessArgs: [file] },
      promptText: 'go',
      cwd: dir,
      autonomyArgs: [],
      timeoutSeconds: 30,
    })

  it('without the variable the engine env is untouched', async () => {
    const { dir, file } = stub()
    delete process.env['PAIR_CODEX_HOME']
    const result = await run(dir, file)
    expect(result.final?.reason).toBe(String(process.env['CODEX_HOME']))
  })

  it('with it, the engine runs under that CODEX_HOME', async () => {
    const { dir, file } = stub()
    const home = mkdtempSync(join(tmpdir(), 'codex-home-'))
    writeFileSync(join(home, 'auth.json'), '{}')
    process.env['PAIR_CODEX_HOME'] = home
    try {
      expect((await run(dir, file)).final?.reason).toBe(home)
    } finally {
      delete process.env['PAIR_CODEX_HOME']
    }
  })

  it('an isolated home without auth.json is a clear failure — no silent fallback to the user home', async () => {
    const { dir, file } = stub()
    const home = mkdtempSync(join(tmpdir(), 'codex-home-'))
    process.env['PAIR_CODEX_HOME'] = home
    try {
      const result = await run(dir, file)
      expect(result.outcome).toBe('failed')
      expect(result.detail).toMatch(/PAIR_CODEX_HOME.*auth\.json/)
    } finally {
      delete process.env['PAIR_CODEX_HOME']
    }
  })
})

describe('spawn-codex-home-relative.integration', () => {
  /** US-623 r0-3: a relative PAIR_CODEX_HOME is resolved against the driver cwd before the check AND the child env. */
  describe('US-623 r0-3 — relative PAIR_CODEX_HOME', () => {
    afterEach(() => {
      delete process.env['PAIR_CODEX_HOME']
      if (driverHome === undefined) delete process.env['CODEX_HOME']
      else process.env['CODEX_HOME'] = driverHome
    })
    const driverHome = process.env['CODEX_HOME']

    const engineStub = () => {
      const dir = mkdtempSync(join(tmpdir(), 'pair-run-'))
      const file = join(dir, 'engine.js')
      writeFileSync(
        file,
        `const o=m=>process.stdout.write(JSON.stringify(m)+'\\n');o({type:'item.completed',item:{type:'agent_message',text:'{"status":"ok","reason":"'+process.env.CODEX_HOME+'"}'}});o({type:'turn.completed',usage:{}});o({type:'result',subtype:'success',result:'{"status":"ok","reason":"'+process.env.CODEX_HOME+'"}'})`,
      )
      const worktree = join(dir, 'story-worktree')
      mkdirSync(worktree)
      return { file, worktree }
    }
    const run = (file: string, cwd: string, id: 'codex' | 'claude' = 'codex') =>
      spawnIteration({
        engine: { ...ENGINES[id], command: process.execPath, headlessArgs: [file] },
        promptText: 'go',
        cwd,
        autonomyArgs: [],
        timeoutSeconds: 30,
      })
    const home = (withAuth: boolean) => {
      const dir = mkdtempSync(join(tmpdir(), 'codex-home-'))
      if (withAuth) writeFileSync(join(dir, 'auth.json'), '{}')
      return dir
    }

    it('witness: relative home (auth.json under the driver cwd), codex cwd elsewhere ⇒ child CODEX_HOME is the absolute resolve(home)', async () => {
      const { file, worktree } = engineStub()
      const rel = relative(process.cwd(), home(true))
      process.env['PAIR_CODEX_HOME'] = rel
      const result = await run(file, worktree)
      expect(result.final?.reason).toBe(resolve(rel))
    })

    it('control: an absolute home reaches the child unchanged', async () => {
      const { file, worktree } = engineStub()
      const abs = home(true)
      process.env['PAIR_CODEX_HOME'] = abs
      expect((await run(file, worktree)).final?.reason).toBe(abs)
    })

    it('control: a relative home with no auth.json under the driver cwd is the clear auth.json error', async () => {
      const { file, worktree } = engineStub()
      process.env['PAIR_CODEX_HOME'] = relative(process.cwd(), home(false))
      const result = await run(file, worktree)
      expect(result.outcome).toBe('failed')
      expect(result.detail).toMatch(/PAIR_CODEX_HOME.*auth\.json/)
    })

    it('control: PAIR_CODEX_HOME unset ⇒ child CODEX_HOME is the driver inherited one, never a resolved cwd', async () => {
      const { file, worktree } = engineStub()
      process.env['CODEX_HOME'] = '/driver/inherited-codex-home'
      expect((await run(file, worktree)).final?.reason).toBe('/driver/inherited-codex-home')
    })

    it('control: a non-codex engine ignores a relative PAIR_CODEX_HOME without auth.json (no error, no override)', async () => {
      const { file, worktree } = engineStub()
      process.env['CODEX_HOME'] = '/driver/inherited-codex-home'
      process.env['PAIR_CODEX_HOME'] = relative(process.cwd(), home(false))
      const result = await run(file, worktree, 'claude')
      expect(result.outcome).not.toBe('failed')
      expect(result.final?.reason).toBe('/driver/inherited-codex-home')
    })
  })
})

describe('spawn-idle-guards.integration', () => {
  // US-600 guard-strength (r0-2, r0-3, r0-4): production is correct; these fail on an injected regression.
  const stub = (script: string) => {
    const cwd = mkdtempSync(join(tmpdir(), 'pair-idle-guard-'))
    const file = join(cwd, 'engine.js')
    writeFileSync(file, script)
    return { engine: { ...ENGINES.claude, command: process.execPath, headlessArgs: [file] }, cwd }
  }
  const run = ({ engine, cwd }: ReturnType<typeof stub>) =>
    spawnIteration({ engine, cwd, promptText: 'go', autonomyArgs: [], idleTimeoutSeconds: 1 })

  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  const pids: number[] = []
  // Safety net only: never part of an assertion path.
  afterEach(() => {
    for (const pid of pids.splice(0)) if (alive(pid)) process.kill(pid, 'SIGKILL')
  })

  describe('spawnIteration idle guards (US-600)', () => {
    it('AC3: an engine ignoring SIGTERM is SIGKILLed — pid not alive once spawnIteration settles', async () => {
      const s = stub(
        `require('fs').writeFileSync('epid',String(process.pid));process.on('SIGTERM',()=>{});setInterval(()=>{},1000)`,
      )
      const result = await run(s)
      const epid = Number(readFileSync(join(s.cwd, 'epid'), 'utf8'))
      pids.push(epid)
      expect(result).toMatchObject({ outcome: 'failed', cause: 'timed-out', stalled: true })
      const until = Date.now() + 1000
      while (alive(epid) && Date.now() < until) await new Promise(done => setTimeout(done, 25))
      expect(alive(epid)).toBe(false)
    }, 20000)

    it.each([
      ['stderr output only', `process.stderr.write('tick\\n')`],
      ['malformed JSON lines', `process.stdout.write('{not json\\n')`],
      ['partial lines without newline', `process.stdout.write('{"type":"system"')`],
    ])(
      'AC2: %s every 300ms does not reset the idle clock',
      async (_label, emit) => {
        const result = await run(stub(`setInterval(()=>{${emit}},300)`))
        expect(result).toMatchObject({ outcome: 'failed', cause: 'timed-out', stalled: true })
      },
      20000,
    )

    it('AC5: a silent engine times out while a concurrent healthy engine still succeeds', async () => {
      const healthy = stub(
        `let n=0;const t=setInterval(()=>{process.stdout.write(JSON.stringify({type:'system',n:n++})+'\\n');if(n===8){clearInterval(t);process.stdout.write(JSON.stringify({type:'result',subtype:'success'})+'\\n')}},300)`,
      )
      const silent = stub(`setInterval(()=>{},1000)`)
      const [ok, stalled] = await Promise.all([run(healthy), run(silent)])
      expect(stalled).toMatchObject({ outcome: 'failed', cause: 'timed-out', stalled: true })
      expect(ok.outcome).toBe('success')
    }, 20000)
  })
})

describe('spawn-reap.integration', () => {
  // US-600 AC3 (r0-1): after idle expiry, work the engine owns (its descendants) is terminated.
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  const deadWithin = async (pid: number, ms: number) => {
    const until = Date.now() + ms
    while (alive(pid) && Date.now() < until) await new Promise(done => setTimeout(done, 50))
    return !alive(pid)
  }

  const pids: number[] = []
  afterEach(() => {
    for (const pid of pids.splice(0)) if (alive(pid)) process.kill(pid, 'SIGKILL')
  })

  // The engine exits on SIGTERM; the descendant inherits stdio and (per case) ignores SIGTERM.
  const engineWithDescendant = (descendantTrapsSigterm: boolean) => {
    const descendant = `require("fs").writeFileSync("dpid",String(process.pid));${
      descendantTrapsSigterm ? 'process.on("SIGTERM",()=>{});' : ''
    }setInterval(()=>{},1000)`
    return `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:'inherit'});process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000)`
  }

  // The engine ignores SIGTERM (still alive at hardStop) and records its pid; the descendant inherits stdio.
  const stubbornEngineWithDescendant = () => {
    const descendant = `require("fs").writeFileSync("dpid",String(process.pid));setInterval(()=>{},1000)`
    return `require("fs").writeFileSync("epid",String(process.pid));require('child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:'inherit'});process.on('SIGTERM',()=>{});setInterval(()=>{},1000)`
  }

  describe('spawnIteration — owned work is gone once the idle timeout settles (US-600 AC3)', () => {
    it.each([
      ['a descendant with default SIGTERM handling', false],
      ['a descendant ignoring SIGTERM', true],
    ])(
      '%s is not alive within 1s of settlement',
      async (_label, traps) => {
        const cwd = mkdtempSync(join(tmpdir(), 'pair-reap-'))
        const file = join(cwd, 'engine.js')
        writeFileSync(file, engineWithDescendant(traps))
        const engine = { ...ENGINES.claude, command: process.execPath, headlessArgs: [file] }

        const result = await spawnIteration({
          engine,
          cwd,
          promptText: 'go',
          autonomyArgs: [],
          idleTimeoutSeconds: 1,
        })

        const dpid = join(cwd, 'dpid')
        expect(existsSync(dpid)).toBe(true)
        const pid = Number(readFileSync(dpid, 'utf8'))
        pids.push(pid)
        expect(result).toMatchObject({ outcome: 'failed', cause: 'timed-out', stalled: true })
        expect(await deadWithin(pid, 1000)).toBe(true)
      },
      15000,
    )

    it('an engine ignoring SIGTERM and its descendant are both not alive within 1s of settlement', async () => {
      const cwd = mkdtempSync(join(tmpdir(), 'pair-reap-'))
      const file = join(cwd, 'engine.js')
      writeFileSync(file, stubbornEngineWithDescendant())
      const engine = { ...ENGINES.claude, command: process.execPath, headlessArgs: [file] }

      const result = await spawnIteration({
        engine,
        cwd,
        promptText: 'go',
        autonomyArgs: [],
        idleTimeoutSeconds: 1,
      })

      expect(existsSync(join(cwd, 'dpid'))).toBe(true)
      const epid = Number(readFileSync(join(cwd, 'epid'), 'utf8'))
      const dpid = Number(readFileSync(join(cwd, 'dpid'), 'utf8'))
      pids.push(epid, dpid)
      expect(result).toMatchObject({ outcome: 'failed', cause: 'timed-out', stalled: true })
      expect(await deadWithin(epid, 1000)).toBe(true)
      expect(await deadWithin(dpid, 1000)).toBe(true)
    }, 20000)
  })
})

describe('workflow-process-ownership.integration', () => {
  function stopWorker(pidFile: string) {
    if (!disk.existsSync(pidFile)) return
    const pid = Number(disk.readFileSync(pidFile))
    try {
      process.kill(pid, 'SIGKILL')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
  }

  it('#704 F3: a crashed workflow engine leaves no live worker when the attempt settles (AC-2)', async () => {
    const cwd = disk.mkdtempSync(join(tmpdir(), 'pair-crash-reap-'))
    const file = join(cwd, 'engine.js')
    const descendant = `process.on('SIGTERM', () => {}); process.send(process.pid); setInterval(() => {}, 1000)`
    disk.writeFileSync(
      file,
      `const child = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
     child.once('message', pid => {
       require('fs').writeFileSync('dpid', String(pid))
       process.exit(1)
     })`,
    )
    try {
      const result = await spawnIteration({
        engine: { ...ENGINES.claude, command: process.execPath, headlessArgs: [file] },
        cwd,
        promptText: 'go',
        autonomyArgs: [],
        diagnoseProcess: true,
      })
      const pid = Number(disk.readFileSync(join(cwd, 'dpid')))
      expect(result).toMatchObject({ outcome: 'failed', process: { exitCode: 1 } })
      // An orphan may remain as a zombie until the OS reaps it. It can no longer touch the worktree.
      expect(
        spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim(),
      ).toMatch(/^(?:Z|$)/)
    } finally {
      stopWorker(join(cwd, 'dpid'))
      disk.rmSync(cwd, { recursive: true, force: true })
    }
  })
})

describe('spawn-transport.integration', () => {
  const groups: number[] = []
  afterEach(async () => {
    const owned = groups.splice(0)
    for (const pid of owned) {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {
        /* already reaped */
      }
    }
    await Promise.all(
      owned.map(async pid => {
        const deadline = Date.now() + 300
        while (alive(pid) && Date.now() < deadline) await new Promise(done => setTimeout(done, 10))
      }),
    )
    vi.restoreAllMocks()
  })

  function alive(pid: number) {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  async function until(check: () => boolean) {
    const deadline = Date.now() + 2000
    while (!check()) {
      if (Date.now() > deadline) throw new Error('stub readiness timed out')
      await new Promise(done => setTimeout(done, 10))
    }
  }
  async function bounded<T>(pending: Promise<T>): Promise<T> {
    return Promise.race([
      pending,
      new Promise<T>((_, reject) =>
        setTimeout(() => reject(new Error('iteration did not settle')), 8000),
      ),
    ])
  }
  function engine(script: string) {
    const cwd = mkdtempSync(join(tmpdir(), 'pair-epipe-'))
    const file = join(cwd, 'engine.cjs')
    writeFileSync(file, script)
    return { stub: { ...ENGINES.pi, command: process.execPath, headlessArgs: [file] }, cwd }
  }
  function err(code: string, message = code) {
    return Object.assign(new Error(message), { code })
  }
  function start(
    script = 'setTimeout(() => process.stdout.write(\'{"type":"agent_settled"}\\n\'), 30)',
  ) {
    const { stub, cwd } = engine(script)
    const pending = spawnIteration({ engine: stub, cwd, promptText: 'go', autonomyArgs: [] })
    const child = spawned.child!
    if (child.pid) groups.push(child.pid)
    return { pending, child, cwd }
  }
  function ownedStub(exitLeader: boolean) {
    const descendant =
      "require('fs').writeFileSync('descendant.pid',String(process.pid));process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"
    return `const fs=require('fs');fs.writeFileSync('engine.pid',String(process.pid));require('child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:'inherit'});process.on('SIGTERM',()=>{});const ready=setInterval(()=>{if(fs.existsSync('descendant.pid')){clearInterval(ready);${exitLeader ? 'process.exit(0)' : `process.stdout.write('{"type":"message_start","message":{"role":"assistant"}}\\n')`}}},5);setInterval(()=>{},1000)`
  }
  async function pids(cwd: string): Promise<[number, number]> {
    await until(() => {
      try {
        return !!readFileSync(join(cwd, 'descendant.pid'), 'utf8')
      } catch {
        return false
      }
    })
    return [
      Number(readFileSync(join(cwd, 'engine.pid'), 'utf8')),
      Number(readFileSync(join(cwd, 'descendant.pid'), 'utf8')),
    ]
  }

  describe('spawnIteration transport ownership (US-594 AC-1, AC-4, AC-5)', () => {
    it.each(['stdout', 'stderr'])(
      '%s EPIPE reaps resistant leader and ready descendant',
      async channel => {
        const { stub, cwd } = engine(ownedStub(false))
        let events = 0
        const pending = spawnIteration({
          engine: stub,
          cwd,
          promptText: 'go',
          autonomyArgs: [],
          idleTimeoutSeconds: 0.2,
          onEvent: () => {
            events++
            spawned.child![channel as 'stdout' | 'stderr']!.emit('error', err('EPIPE'))
          },
        })
        if (spawned.child?.pid) groups.push(spawned.child.pid)
        const [leader, descendant] = await pids(cwd)
        expect(await bounded(pending)).toMatchObject({
          outcome: 'failed',
          detail: expect.stringContaining('EPIPE'),
        })
        expect(events).toBe(1)
        expect(alive(leader)).toBe(false)
        expect(alive(descendant)).toBe(false)
      },
      10000,
    )

    it.each([
      ['EPIPE', 'resolves'],
      ['EPERM', 'rejects'],
    ])(
      'child %s reaps resistant leader and ready descendant',
      async (code, mode) => {
        const { stub, cwd } = engine(ownedStub(false))
        const pending = spawnIteration({
          engine: stub,
          cwd,
          promptText: 'go',
          autonomyArgs: [],
          idleTimeoutSeconds: 0.2,
          onEvent: () => spawned.child!.emit('error', err(code)),
        })
        if (spawned.child?.pid) groups.push(spawned.child.pid)
        const [leader, descendant] = await pids(cwd)
        if (mode === 'rejects') await expect(bounded(pending)).rejects.toMatchObject({ code })
        else expect(await bounded(pending)).toMatchObject({ outcome: 'failed' })
        expect(alive(leader)).toBe(false)
        expect(alive(descendant)).toBe(false)
      },
      10000,
    )

    it('stdout EPIPE reaps descendant after leader exits', async () => {
      const { pending, child, cwd } = start(ownedStub(true))
      const [leader, descendant] = await pids(cwd)
      await until(() => child.exitCode !== null)
      child.stdout!.emit('error', err('EPIPE'))
      expect(await pending).toMatchObject({
        outcome: 'failed',
        detail: expect.stringContaining('EPIPE'),
      })
      expect(alive(leader)).toBe(false)
      expect(alive(descendant)).toBe(false)
    }, 10000)

    it('stderr EPIPE reaps descendant after leader exits', async () => {
      const { stub, cwd } = engine(ownedStub(true))
      const pending = spawnIteration({
        engine: stub,
        cwd,
        promptText: 'go',
        autonomyArgs: [],
        idleTimeoutSeconds: 0.2,
      })
      const child = spawned.child!
      if (child.pid) groups.push(child.pid)
      const [leader, descendant] = await pids(cwd)
      await until(() => child.exitCode !== null)
      child.stderr!.emit('error', err('EPIPE'))
      expect(await bounded(pending)).toMatchObject({
        outcome: 'failed',
        detail: expect.stringContaining('EPIPE'),
      })
      expect(alive(leader)).toBe(false)
      expect(alive(descendant)).toBe(false)
    }, 10000)

    it('idle timeout reaps resistant leader and ready descendant', async () => {
      const { stub, cwd } = engine(ownedStub(false))
      const pending = spawnIteration({
        engine: stub,
        cwd,
        promptText: 'go',
        autonomyArgs: [],
        idleTimeoutSeconds: 0.3,
      })
      if (spawned.child?.pid) groups.push(spawned.child.pid)
      const [leader, descendant] = await pids(cwd)
      expect(await bounded(pending)).toMatchObject({
        outcome: 'failed',
        cause: 'timed-out',
        stalled: true,
      })
      expect(alive(leader)).toBe(false)
      expect(alive(descendant)).toBe(false)
    }, 10000)

    it('next dispatch starts after EPIPE-owned processes exit', async () => {
      const { stub, cwd } = engine(ownedStub(false))
      const first = spawnIteration({
        engine: stub,
        cwd,
        promptText: 'go',
        autonomyArgs: [],
        idleTimeoutSeconds: 0.2,
        onEvent: () => spawned.child!.stdout!.emit('error', err('EPIPE')),
      })
      if (spawned.child?.pid) groups.push(spawned.child.pid)
      const [leader, descendant] = await pids(cwd)
      expect((await first).outcome).toBe('failed')
      const next = start('process.stdout.write(\'{"type":"agent_settled"}\\n\')')
      expect(alive(leader)).toBe(false)
      expect(alive(descendant)).toBe(false)
      expect((await next.pending).outcome).toBe('success')
    }, 5000)

    it('healthy terminal succeeds', async () => {
      expect(
        (await start('process.stdout.write(\'{"type":"agent_settled"}\\n\')').pending).outcome,
      ).toBe('success')
    })
    it('missing engine returns controlled failure', async () => {
      const cwd = mkdtempSync(join(tmpdir(), 'pair-missing-engine-'))
      const oldPath = process.env['PATH']
      process.env['PATH'] = cwd
      try {
        expect(
          await spawnIteration({ engine: ENGINES.pi, cwd, promptText: 'go', autonomyArgs: [] }),
        ).toMatchObject({ outcome: 'failed', detail: expect.stringContaining('pi') })
      } finally {
        process.env['PATH'] = oldPath
      }
    })

    it.each(['stdout', 'stderr'])('%s EPIPE alone returns controlled failure', async channel => {
      const { pending, child } = start()
      child[channel as 'stdout' | 'stderr']!.emit('error', err('EPIPE'))
      await expect(pending).resolves.toMatchObject({ outcome: 'failed' })
    })
    it.each(['stdout', 'stderr'])('%s EIO alone rejects', async channel => {
      const { pending, child } = start()
      child[channel as 'stdout' | 'stderr']!.emit('error', err('EIO', 'disk fault'))
      await expect(pending).rejects.toThrow('disk fault')
    })
    it('keeps an unrelated stderr error visible', async () => {
      const { pending, child } = start()
      child.stderr!.emit('error', err('EIO', 'disk fault'))
      await expect(pending).rejects.toThrow('disk fault')
    })
    it.each(['stdout', 'stderr'])('%s EPIPE then EIO rejects with EIO', async channel => {
      const { pending, child } = start()
      child[channel as 'stdout' | 'stderr']!.emit('error', err('EPIPE'))
      child[channel as 'stdout' | 'stderr']!.emit('error', err('EIO', 'disk fault'))
      await expect(pending).rejects.toThrow('disk fault')
    })
    it.each(['stdout', 'stderr'])('%s EIO then EPIPE keeps EIO', async channel => {
      const { pending, child } = start()
      child[channel as 'stdout' | 'stderr']!.emit('error', err('EIO', 'disk fault'))
      child[channel as 'stdout' | 'stderr']!.emit('error', err('EPIPE'))
      await expect(pending).rejects.toThrow('disk fault')
    })
    it.each([
      ['stdout', 'stderr'],
      ['stderr', 'stdout'],
    ] as const)('%s EPIPE then %s EIO reports EIO', async (epipeChannel, eioChannel) => {
      const { pending, child } = start()
      child[epipeChannel]!.emit('error', err('EPIPE'))
      child[eioChannel]!.emit('error', err('EIO', 'disk fault'))
      await expect(pending).rejects.toThrow('disk fault')
    })
    it.each([
      ['stdout', 'stderr'],
      ['stderr', 'stdout'],
    ] as const)('%s EIO then %s EPIPE keeps EIO', async (eioChannel, epipeChannel) => {
      const { pending, child } = start()
      child[eioChannel]!.emit('error', err('EIO', 'disk fault'))
      child[epipeChannel]!.emit('error', err('EPIPE'))
      await expect(pending).rejects.toThrow('disk fault')
    })
    it('stderr ABORT_ERR is ignored', async () => {
      const { pending, child } = start()
      child.stderr!.emit('error', err('ABORT_ERR'))
      await expect(pending).resolves.toMatchObject({ outcome: 'success' })
    })
    it('stdout ABORT_ERR after EPIPE is controlled cancellation', async () => {
      const { pending, child } = start()
      child.stderr!.emit('error', err('EPIPE'))
      child.stdout!.emit('error', err('ABORT_ERR'))
      await expect(pending).resolves.toMatchObject({ outcome: 'failed' })
    })
    it('child EPERM alone rejects', async () => {
      const { pending, child } = start()
      child.emit('error', err('EPERM', 'kill EPERM'))
      await expect(pending).rejects.toThrow('kill EPERM')
    })
    it.each(['stdout', 'stderr'])('child then pipe %s EPIPE rejects with EPERM', async channel => {
      const { pending, child } = start()
      child.emit('error', err('EPERM', 'kill EPERM'))
      child[channel as 'stdout' | 'stderr']!.emit('error', err('EPIPE'))
      await expect(pending).rejects.toThrow('kill EPERM')
    })
    it.each(['stdout', 'stderr'])('pipe then child %s EPIPE rejects with EPERM', async channel => {
      const { pending, child } = start()
      child[channel as 'stdout' | 'stderr']!.emit('error', err('EPIPE'))
      child.emit('error', err('EPERM', 'kill EPERM'))
      await expect(pending).rejects.toThrow('kill EPERM')
    })
    it('child first error survives duplicate child and pipe notifications', async () => {
      const { pending, child } = start()
      child.emit('error', err('EPERM', 'first child fault'))
      child.emit('error', err('EIO', 'second child fault'))
      child.stdout!.emit('error', err('EPIPE'))
      await expect(pending).rejects.toThrow('first child fault')
    })
    it('child EPIPE then EPERM reports EPERM', async () => {
      const { pending, child } = start()
      child.emit('error', err('EPIPE'))
      child.emit('error', err('EPERM', 'late EPERM'))
      await expect(pending).rejects.toThrow('late EPERM')
    })
    it('child EPIPE alone returns controlled failure', async () => {
      const { pending, child } = start()
      child.emit('error', err('EPIPE'))
      await expect(pending).resolves.toMatchObject({
        outcome: 'failed',
        detail: expect.stringContaining('EPIPE'),
      })
    })
    it('duplicate EPIPE across stdout and stderr stays controlled', async () => {
      const { pending, child } = start()
      child.stdout!.emit('error', err('EPIPE'))
      child.stderr!.emit('error', err('EPIPE'))
      await expect(pending).resolves.toMatchObject({ outcome: 'failed' })
    })
    it.each(['stdout', 'stderr', 'child'])(
      'late %s EPIPE is contained while unrelated error is reported',
      async channel => {
        const { pending, child } = start('process.stdout.write(\'{"type":"agent_settled"}\\n\')')
        expect((await pending).outcome).toBe('success')
        const report = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const target = channel === 'child' ? child : child[channel as 'stdout' | 'stderr']!
        target.emit('error', err('EPIPE'))
        target.emit('error', err('EIO', 'late EIO'))
        expect(report).toHaveBeenCalledOnce()
        expect(report.mock.calls[0]?.[0]).toMatchObject({ code: 'EIO', message: 'late EIO' })
      },
    )
  })
})
