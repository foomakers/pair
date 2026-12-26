import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WorkflowsConfig } from '../configuration'
import { start } from '../engine'
import { runHostProcess } from '../worktree/host-process'
import { openSession, sessionRun } from './session'

const card = vi.hoisted(() => ({ status: 'Review' }))
const cardFacts = () => ({ id: '1', labels: [], status: card.status, closed: false, title: 't' })

vi.mock('../worktree/session', () => ({
  sessionCardStatus: () => card.status,
  sessionBoardMacrostate: (_authority: string, _main: string, state: string) => state,
  sessionWorktree: () => '/worktree',
}))
vi.mock('../worktree/host-process', () => ({
  runHostProcess: vi.fn(async () => ({
    status: 0,
    stdout: JSON.stringify(cardFacts()),
    stderr: '',
  })),
}))
vi.mock('./session-project', async importOriginal => ({
  ...(await importOriginal<typeof import('./session-project')>()),
  workflowScripts: () => '',
  controlStateScript: () => '',
  readAdoption: () => '',
  checkSessionWorkflowSkills: () => undefined,
  workflowSummary: () => ({}),
}))

const workflow = {
  file: 'delivery.yaml',
  text: 'version: 1\nname: delivery\nselect:\n  filter: { status: [Ready] }\nsteps:\n  work: { kind: generic, skill: x }\n',
}
let main = ''
beforeEach(() => {
  vi.mocked(runHostProcess).mockClear()
  card.status = 'Review'
  main = mkdtempSync(join(process.cwd(), 'session-test-'))
})
afterEach(() => rmSync(main, { recursive: true, force: true }))

it('#830 AC1 resumes an unfinished run whose card left the selection status', async () => {
  const project = { main, cwd: main, scriptDir: main }
  await start(sessionRun(main, 'delivery-1'), workflow, { card: '1' })
  const opened = await openSession(project, { runId: 'delivery-1', engine: 'claude' })
  expect(opened).toMatchObject({ status: 'resumed' })
})

it('#923 F1 reads the card with the frozen deadline when reopening a session', async () => {
  const project = { main, cwd: main, scriptDir: main }
  await start(sessionRun(main, 'delivery-1'), workflow, {
    card: '1',
    configuration: {
      text: 'version: 1\nname: session\ndefaults: { engine: claude }\nhost-command-timeout-seconds: 1\n',
    },
  })
  await openSession(project, { runId: 'delivery-1', engine: 'claude' })
  expect(runHostProcess).toHaveBeenLastCalledWith(
    process.execPath,
    ['workflow-facts.mjs', 'workflow-card', '1'],
    main,
    { timeout: 1000, env: { PAIR_HOST_COMMAND_TIMEOUT_MS: '1000' } },
  )
})

function openFreshSession(seconds: number, workflows: WorkflowsConfig, config?: string) {
  const project = { main, cwd: main, scriptDir: main }
  const configurations = join(main, '.pair/adoption/tech/configurations')
  mkdirSync(configurations, { recursive: true })
  writeFileSync(join(main, workflow.file), workflow.text)
  writeFileSync(join(main, 'pair.config.json'), JSON.stringify({ workflows }))
  writeFileSync(
    join(configurations, 'mine.yaml'),
    `version: 1\nname: mine\ndefaults: { engine: claude }\nhost-command-timeout-seconds: ${seconds}\n`,
  )
  card.status = 'Ready'
  return openSession(project, { workflow: workflow.file, card: '1', engine: 'claude', config })
}

const tiered = { default: { configuration: 'mine', tiers: { 'risk:red': 'mine' } } }
const mapped = { delivery: { configuration: 'mine' } }
const byEngine = { default: { configuration: { claude: 'mine' } } }

it.each([
  { source: 'F2 flag over tiers', workflows: tiered, flag: 'mine', seconds: 1, timeout: 1000 },
  { source: 'F3 workflow mapping', workflows: mapped, seconds: 1, timeout: 1000 },
  { source: 'F3 default engine map', workflows: byEngine, seconds: 300, timeout: 300_000 },
  { source: 'F3 label bootstrap', workflows: tiered, seconds: 1, timeout: 30_000 },
])('#923 $source sets the first read timeout', async ({ workflows, flag, seconds, timeout }) => {
  await openFreshSession(seconds, workflows, flag)
  expect(runHostProcess).toHaveBeenCalledExactlyOnceWith(
    process.execPath,
    ['workflow-facts.mjs', 'workflow-card', '1'],
    main,
    { timeout, env: { PAIR_HOST_COMMAND_TIMEOUT_MS: String(timeout) } },
  )
})

it('#923 F3 rejects an invalid mapped timeout before the first card read', async () => {
  await expect(openFreshSession(301, mapped)).rejects.toThrow('host-command-timeout-seconds')
  expect(runHostProcess).not.toHaveBeenCalled()
})
