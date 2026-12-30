import { spawnSync } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'

vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }))

const scripts = '../../dataset/.skills/capability/workflow/scripts'
const { default: githubAdapter } = await import(`${scripts}/host/github.mjs`)
const { workflowCards } = await import(`${scripts}/card-facts.mjs`)

const boardItem = (project: string, name: string) => ({
  project: { id: project },
  fieldValueByName: { name },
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
      const foreignItem = boardItem('other', 'Done')
      const itemsFor = (id: string) => {
        if (id === '3') return []
        if (id === '2') return [foreignItem]
        return [foreignItem, boardItem('board', id === '1' ? 'Ready' : 'Review')]
      }
      let boardReads = 0

      vi.mocked(spawnSync).mockImplementation((_bin, argv) => {
        const args = argv as string[]
        const [group, command, id] = args
        switch (`${group} ${command}`) {
          case 'repo view':
            return { status: 0, stdout: 'owner/repo', stderr: '' }
          case 'project list':
            return ok({ projects: [{ id: 'board', title: 'Delivery' }] })
          case 'issue view': {
            const fields = args.at(-1)?.split(',') ?? []
            if (fields.includes('projectItems')) boardReads++
            if (id === '3') return { status: 1, stdout: '', stderr: 'issue unavailable' }
            return ok({ title: `Card ${id}`, state: 'OPEN' })
          }
          case 'api graphql': {
            const query = args.find(arg => arg.startsWith('query=') && arg.includes('projectItems'))
            if (!query) break
            boardReads++
            const issues = Object.fromEntries(
              Array.from(
                query.matchAll(/(?:(\w+)\s*:\s*)?issue\s*\(\s*number\s*:\s*(\$\w+|\d+)/g),
                ([, alias, number]) => {
                  const card = number.startsWith('$')
                    ? (args.find(arg => arg.startsWith(`${number.slice(1)}=`))?.split('=')[1] ?? '')
                    : number
                  return [
                    alias ?? 'issue',
                    card === '3' ? null : { projectItems: { nodes: itemsFor(card) } },
                  ]
                },
              ),
            )
            return ok({ data: { repository: issues } })
          }
        }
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
