import { spawnSync } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'

vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }))

const scripts = '../../dataset/.skills/capability/workflow/scripts'
const { default: githubAdapter } = await import(`${scripts}/host/github.mjs`)
const { workflowCards } = await import(`${scripts}/card-facts.mjs`)

const boardItem = (number: number, name: string, repo = 'owner/repo') => ({
  content_type: 'Issue',
  content: { number, repository_url: 'https://api.github.com/repos/' + repo },
  fields: [{ id: 5, value: { name: { raw: name } } }],
})

describe('#940 AC2 GitHub grouped workflow cards', () => {
  it.each([
    [1, undefined],
    [3, undefined],
    [10, undefined],
    [3, ['status']],
  ] as const)(
    'reads board data once for a group of %i cards with factory facts %s',
    (size, factoryFacts) => {
      const ids = Array.from({ length: size }, (_, i) => String(size - i))
      const ok = (value: unknown) => ({ status: 0, stdout: JSON.stringify(value), stderr: '' })
      // #939 AC1/AC2 and #940 AC2. One paginated REST read across all requested cards.
      let boardReads = 0
      vi.mocked(spawnSync).mockImplementation((_bin, argv) => {
        const args = argv as string[]
        const path = args[1] === '--paginate' ? args[2] : args[1]
        if (args[0] !== 'api') throw new Error('Expected REST')
        if (path === 'repos/{owner}/{repo}') return { status: 0, stdout: 'owner/repo', stderr: '' }
        if (path === 'orgs/owner/projectsV2?per_page=100')
          return ok([{ number: 1, node_id: 'board', title: 'Delivery' }])
        if (path === 'orgs/owner/projectsV2/1/fields?per_page=100')
          return ok([{ id: 5, name: 'Status', data_type: 'single_select' }])
        if (path === 'orgs/owner/projectsV2/1/items?per_page=100&fields=5') {
          boardReads++
          expect(args).toContain('--paginate')
          const first = [boardItem(2, 'Done', 'owner/other'), boardItem(10, 'Review')]
          const last = ids
            .filter(id => !['2', '3', '10'].includes(id))
            .map(id => boardItem(Number(id), id === '1' ? 'Ready' : 'Review'))
          return {
            status: 0,
            stdout: JSON.stringify(first) + '\n' + JSON.stringify(last),
            stderr: '',
          }
        }
        const id = /^repos\/\{owner\}\/\{repo\}\/issues\/(\d+)$/.exec(path)?.[1]
        if (id === '3') return { status: 1, stdout: '', stderr: 'issue unavailable' }
        if (id) return ok({ title: `Card ${id}`, state: 'open' })
        throw new Error(`Unexpected gh command: ${args.join(' ')}`)
      })

      const host = {
        pmTool: 'github',
        pm: githubAdapter.instantiate({ wayOfWorking: '- `pm-project`: `Delivery`' }),
      }
      const { cards } = workflowCards(host, { cards: ids.join(','), listedIds: true, factoryFacts })

      expect(cards).toMatchObject(
        ids.map(id => {
          if (id === '3') return { id, error: 'card-unreadable: issue unavailable' }
          const boardState = id === '1' ? 'Ready' : id === '2' ? null : 'Review'
          return { id, title: `Card ${id}`, boardState }
        }),
      )
      for (const card of cards) expect(card).not.toHaveProperty('boardError')
      expect(boardReads).toBe(1)
    },
  )
})
