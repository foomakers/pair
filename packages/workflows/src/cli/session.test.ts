import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { start } from '../engine'
import { openSession, sessionRun } from './session'

const card = vi.hoisted(() => ({ status: 'Review' }))

vi.mock('../worktree/session', () => ({
  sessionCard: () => ({ id: '1', labels: [], status: card.status, closed: false, title: 't' }),
  sessionCardStatus: () => card.status,
  sessionBoardMacrostate: (_authority: string, _main: string, state: string) => state,
  sessionWorktree: () => '/worktree',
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
  main = mkdtempSync(join(process.cwd(), 'session-test-'))
})
afterEach(() => rmSync(main, { recursive: true, force: true }))

it('#830 AC1 resumes an unfinished run whose card left the selection status', async () => {
  card.status = 'Review'
  const project = { main, cwd: main, scriptDir: main }
  await start(sessionRun(main, 'delivery-1'), workflow, { card: '1' })
  const opened = await openSession(project, { runId: 'delivery-1', engine: 'claude' })
  expect(opened).toMatchObject({ status: 'resumed' })
})
