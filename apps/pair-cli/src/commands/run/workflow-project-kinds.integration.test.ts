import { expect, it, vi } from 'vitest'
import { tmpdir } from 'os'
import { join } from 'path'
import { fileSystemService as fs } from '@pair/content-ops'
import { handleRunCommand } from './handler'
import { parseRunCommand } from './parser'

const KIND = `version: 1
name: scan
skill: my-skill
outputs:
  required: [severity]
  properties: { severity: { enum: [low, high] } }
`
const WORKFLOW = `version: 1
name: root
steps:
  scan: { kind: scan }
  after: { kind: generic, skill: my-skill, when: { output: scan.severity, is: [high] } }
`

function project() {
  const dir = fs.mkdtempSync(join(tmpdir(), 'pair-project-kinds-'))
  const write = (path: string, text: string) => {
    fs.mkdirSync(join(dir, path, '..'), { recursive: true })
    fs.writeFileSync(join(dir, path), text)
  }
  write('.claude/skills/my-skill/SKILL.md', '# skill\n')
  write('.pair/adoption/tech/workflows/root.yaml', WORKFLOW)
  write('.pair/adoption/tech/kinds/scan.yaml', KIND)
  return { dir, write }
}

function run(dir: string, replies: string[], flags: object = {}, name = 'root') {
  const lines: string[] = []
  const log = (...args: unknown[]) => void lines.push(args.join(' '))
  vi.spyOn(console, 'log').mockImplementation(log)
  vi.spyOn(console, 'error').mockImplementation(log)
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  const messages: string[] = []
  const exec = () =>
    handleRunCommand(parseRunCommand({ card: '717', cwd: dir, ...flags }, [name]), fs, {
      workflow: {
        readCard: async () => ({ title: 'A card' }),
        engineAvailable: () => true,
        prepareWorktree: async () => dir,
        runIteration: async input => {
          messages.push(input.promptText)
          const reply = replies[messages.length - 1] ?? '{"status":"ok","summary":"done"}'
          input.onEvent?.({
            type: 'result',
            subtype: 'success',
            result: `\`\`\`json\n${reply}\n\`\`\``,
          })
          return { outcome: 'success', detail: 'success' }
        },
      },
    })
  return { exec, lines, messages }
}

it('runs a step of a project kind and routes on its declared output (#717 AC-3, AC-4)', async () => {
  const { dir } = project()
  try {
    const { exec, messages } = run(dir, ['{"status":"ok","summary":"s","severity":"high"}'])
    expect(await exec()).toBe(0)
    expect(messages).toHaveLength(2)
    expect(messages[0]).toContain('severity')
  } finally {
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

it('fails a project kind step with a missing output as invalid-result (#717 AC-4)', async () => {
  const { dir } = project()
  try {
    const { exec, messages } = run(dir, ['{"status":"ok","summary":"s"}'])
    expect(await exec()).toBe(1)
    expect(messages).toHaveLength(1)
  } finally {
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

it('resumes with the frozen kind declaration and warns the file changed (#717 AC-8)', async () => {
  const { dir, write } = project()
  try {
    const first = run(dir, ['{"status":"failed","summary":"retry","reason":"retry"}'])
    expect(await first.exec()).toBe(1)
    vi.restoreAllMocks()
    write(
      '.pair/adoption/tech/kinds/scan.yaml',
      'version: 1\nname: scan\nskill: my-skill\nbogus: 1\n',
    )
    const second = run(dir, ['{"status":"ok","summary":"s","severity":"low"}'])
    expect(await second.exec()).toBe(0)
    expect(second.lines.some(line => line.includes('project kind files changed'))).toBe(true)
  } finally {
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

it('refuses an unknown kind before any launch, listing both kind sets (#717 AC-7)', async () => {
  const { dir, write } = project()
  try {
    write('.pair/adoption/tech/workflows/root.yaml', WORKFLOW.replace('kind: scan', 'kind: nope'))
    const { exec, lines, messages } = run(dir, [])
    expect(await exec()).toBe(1)
    expect(messages).toHaveLength(0)
    expect(lines.join('\n')).toMatch(/unknown kind 'nope'.*implement.*scan/s)
  } finally {
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

const COPY = `version: 1
name: quick
steps:
  implement: { kind: generic, skill: my-skill }
  review: { kind: generic, skill: my-skill }
`

/** Runs `name` of a fixture project that holds `files`, with a fake skill; the exit code and output. */
async function customized(files: Record<string, string>, name: string, flags: object = {}) {
  const { dir, write } = project()
  try {
    for (const [path, text] of Object.entries(files)) write(path, text)
    const { exec, lines, messages } = run(dir, [], flags, name)
    return { code: await exec(), lines: lines.join('\n'), launches: messages.length, dir }
  } finally {
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

it('names the project file a dry run resolved, not the KB default (#717 AC-1)', async () => {
  const { code, lines, dir } = await customized(
    { '.pair/adoption/tech/workflows/quick.yaml': COPY },
    'quick',
    { dryRun: true },
  )
  expect(code).toBe(0)
  expect(lines).toContain(join(dir, '.pair/adoption/tech/workflows/quick.yaml'))
})

it('runs a workflow that includes a shipped one between its own steps (#717 AC-2)', async () => {
  const { code, launches } = await customized(
    {
      '.pair/adoption/tech/workflows/mine.yaml':
        'version: 1\nname: mine\nsteps:\n  before: { kind: generic, skill: my-skill }\n  inner: { kind: generic, uses: shared }\n  after: { kind: generic, skill: my-skill }\n',
      '.pair/adoption/tech/workflows/shared.yaml':
        'version: 1\nname: shared\nsteps:\n  work: { kind: generic, skill: my-skill }\n',
    },
    'mine',
  )
  expect(code).toBe(0)
  expect(launches).toBe(3)
})

it('runs a project copy of a shipped workflow with a step removed (#717 AC-2)', async () => {
  const { code, launches } = await customized(
    { '.pair/adoption/tech/workflows/quick.yaml': COPY },
    'quick',
  )
  expect(code).toBe(0)
  expect(launches).toBe(2)
})
