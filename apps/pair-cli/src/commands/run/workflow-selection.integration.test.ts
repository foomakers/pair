import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { fileSystemService } from '@pair/content-ops'
import { loadConfigWithOverrides } from '#config'
import { readWorkflowCard, readWorkflowCards } from './workflow-selection'

describe('card-read-pm-agnostic.integration', () => {
  /**
   * US-572 AC7: on `pm-tool: filesystem` (+ `code-host: github`) pair-cli reads the card through the
   * installed workflow skill's bound adapter — the backlog file — with no `gh` on PATH at all.
   */
  const SCRIPTS_SRC = join(
    __dirname,
    '../../../../../packages/knowledge-hub/dataset/.skills/capability/workflow/scripts',
  )
  const CARD =
    '# US 01-01-001: Login\n\n**Status**: In Progress\n**Labels**: risk:yellow, cli\n\nbody\n'

  let root: string
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'card-read-fs-')))
    cpSync(SCRIPTS_SRC, join(root, '.claude/skills/pair-capability-workflow/scripts'), {
      recursive: true,
    })
    mkdirSync(join(root, '.pair/adoption/tech'), { recursive: true })
    writeFileSync(
      join(root, '.pair/adoption/tech/way-of-working.md'),
      '- `pm-tool`: `filesystem`\n\n## Git Workflow\n\n- `code-host`: `github`\n',
    )
    const stories = join(root, '.pair/adoption/product/backlog/03-user-stories')
    mkdirSync(join(stories, 'in-progress'), { recursive: true })
    mkdirSync(join(stories, 'completed'), { recursive: true })
    writeFileSync(join(stories, 'in-progress/01-01-001-login.md'), CARD)
    writeFileSync(join(stories, 'completed/01-01-002-logout.md'), '# Logout\n\n**Status**: Done\n')
    const bin = join(root, 'bin')
    mkdirSync(bin)
    symlinkSync(process.execPath, join(bin, 'node'))
    vi.stubEnv('PATH', bin)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  function readCard(card: string) {
    const project = loadConfigWithOverrides(fileSystemService, { projectRoot: root }).config
    return readWorkflowCard({ fs: fileSystemService, project, cwd: root, main: root }, card)
  }

  describe('pair-cli reads a filesystem card through the bound adapter (US-572)', () => {
    it('labels, title and board state come from the backlog file', async () => {
      expect(await readCard('01-01-001')).toMatchObject({
        labels: ['risk:yellow', 'cli'],
        title: 'US 01-01-001: Login',
        boardState: 'In Progress',
      })
    })

    it.each([
      ['01-01-001', false],
      ['01-01-002', true],
    ])('reports whether card %s is closed', async (card, closed) => {
      expect(await readCard(card)).toMatchObject({ closed })
    })

    it.each(['09-09-009', '../etc'])('refuses unreadable card %s', async card => {
      await expect(readCard(card)).rejects.toThrow()
    })
  })

  it.each([false, true])(
    '#940 940-FACTORY-01 reuses GitHub inventory with status requested: %s',
    async includeStatus => {
      writeFileSync(
        join(root, '.pair/adoption/tech/way-of-working.md'),
        '- `pm-tool`: `github`\n- `pm-project`: `Delivery`\n',
      )
      const gh = join(root, 'bin/gh')
      const calls = join(root, 'gh-calls')
      writeFileSync(
        gh,
        `#!/usr/bin/env node
const args = process.argv.slice(2)
const command = args[1] === '--paginate' ? args[2] : args[1]
if (args[0] !== 'api') throw new Error('Expected REST')
const json = value => console.log(JSON.stringify(value))
if (command === 'repos/{owner}/{repo}') {
  console.log('owner/repo')
} else {
  require('node:fs').appendFileSync(${JSON.stringify(calls)}, command + '\\n')
  if (command.startsWith('repos/{owner}/{repo}/issues?')) {
    json(Array.from({ length: 11 }, (_, index) => ({
      number: index + 1, title: 'Listed bug', type: { name: 'Bug' },
      state: 'open', body: 'x'.repeat(16000), labels: [], assignees: [],
    })))
  } else if (command.startsWith('orgs/owner/projectsV2?')) {
    json([{ number: 1, node_id: 'board', title: 'Delivery' }])
  } else if (command.includes('/fields?')) {
    json([{ id: 5, name: 'Status', data_type: 'single_select' }])
  } else if (command.includes('/items?')) {
    json(Array.from({ length: 11 }, (_, index) => ({
      content_type: 'Issue',
      content: { number: index + 1, repository_url: 'https://api.github.com/repos/owner/repo' },
      fields: [{ id: 5, value: { name: { raw: 'Ready' } } }],
    })))
  } else {
    console.error('individual issue read unavailable')
    process.exitCode = 1
  }
}
`,
        { mode: 0o755 },
      )
      vi.stubEnv('PAIR_GH_BIN', gh)
      const project = loadConfigWithOverrides(fileSystemService, { projectRoot: root }).config
      const { cards } = await readWorkflowCards(
        { fs: fileSystemService, project, cwd: root, main: root },
        { factoryFacts: includeStatus ? ['type', 'status'] : ['type'] },
      )

      expect(
        cards.map(card => [card.id, card.cardType, card.body.length, card.boardState]),
      ).toEqual(
        Array.from({ length: 11 }, (_, index) => [
          String(index + 1),
          'bug',
          16000,
          includeStatus ? 'Ready' : null,
        ]),
      )
      const commands = readFileSync(calls, 'utf8').trim().split('\n')
      expect(commands[0]).toMatch(/^repos\/\{owner\}\/\{repo\}\/issues\?/)
      const group = [
        'orgs/owner/projectsV2?per_page=100',
        'orgs/owner/projectsV2/1/fields?per_page=100',
        'orgs/owner/projectsV2/1/items?per_page=100&fields=5',
      ]
      expect(commands.slice(1)).toEqual(includeStatus ? [...group, ...group] : [])
    },
  )
})
