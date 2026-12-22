import { describe, expect, it } from 'vitest'
import { fileSystemService as fs } from '@pair/content-ops'
import { execFileSync } from 'child_process'
import { createRequire } from 'module'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'
import { ghBoard } from './card-board'

// AC-13: the board state set on the card's project item, membership first. Fake `gh`, real adapter.
const SCRIPTS = resolve(__dirname, '../../../../../.claude/skills/pair-capability-workflow/scripts')
const WOW = '# way\n\n- `pm-project`: `B`\n- GitHub Projects\n'

const setup = (member: boolean, failWrites = false) => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'pair-board-'))
  const log = join(dir, 'log.json')
  fs.writeFileSync(log, JSON.stringify({ member, calls: [] }))
  fs.mkdirSync(join(dir, '.pair/adoption/tech'), { recursive: true })
  fs.writeFileSync(join(dir, '.pair/adoption/tech/way-of-working.md'), WOW)
  const bin = join(dir, 'gh')
  fs.writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require('fs'); const a = process.argv.slice(2); const s = JSON.parse(fs.readFileSync(${JSON.stringify(log)}, 'utf8'))
const q = (a.find(x => x.startsWith('query=')) || '').slice(6); const out = x => process.stdout.write(JSON.stringify(x))
s.calls.push(q.split('{')[0] + (a.find(x => x.startsWith('option=')) || ''))
const save = () => fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(s))
if (a[0] === 'repo') process.stdout.write('o/r\\n')
else if (a[0] === 'project') out({ projects: [{ id: 'P1', title: 'B', number: 1 }] })
else if (q.startsWith('mutation($project:ID!,$content')) { ${failWrites ? 'process.exit(1)' : 's.member = true'} ; out({}) }
else if (q.startsWith('mutation')) { s.set = a.find(x => x.startsWith('option=')).slice(7); out({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { fieldValueByName: { name: s.set === 'o2' ? 'Review' : 'Todo' } } } } }) }
else out({ data: { repository: { issue: { id: 'I1', projectItems: { nodes: s.member ? [{ id: 'IT1', project: { id: 'P1', title: 'B', fields: { nodes: [{ id: 'F1', name: 'Status', options: [{ id: 'o1', name: 'Todo' }, { id: 'o2', name: 'Review' }] }] } } }] : [] } } } } })
save()
`,
  )
  fs.chmodSync(bin, 0o755)
  return { dir, bin, read: () => JSON.parse(fs.readFileSync(log)) }
}

/** As released: tsc output bundled by ncc (package-manual.sh). */
const bundled = (dir: string): typeof ghBoard => {
  const entry = join(dir, 'card-board.js')
  const { outputText } = ts.transpileModule(fs.readFileSync(join(__dirname, 'card-board.ts')), {
    compilerOptions: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022 },
  })
  fs.writeFileSync(entry, outputText)
  const out = join(dir, 'bundle')
  const ncc = require.resolve('@vercel/ncc/dist/ncc/cli.js')
  const args = [ncc, 'build', entry, '--minify', '-o', out]
  execFileSync(process.execPath, args, { stdio: 'pipe' })
  return createRequire(__filename)(join(out, 'index.js')).ghBoard
}

describe('ghBoard.setState', () => {
  it('sets the Status option id of the literal on the card item', async () => {
    const t = setup(true)
    await ghBoard(fs, SCRIPTS, t.dir, t.bin).setState('627', 'Review')
    expect(t.read().set).toBe('o2')
  })

  it('loads the adapter from the bundled CLI (#871; platform: darwin, linux)', async () => {
    const t = setup(true)
    const scripts = join(t.dir, 'sp #ace')
    execFileSync('cp', ['-R', SCRIPTS, scripts])
    await bundled(t.dir)(fs, scripts, t.dir, t.bin).setState('627', 'Review')
    expect(t.read().set).toBe('o2')
  }, 60_000)

  it('adds the item when it is not on the board, then sets the state', async () => {
    const t = setup(false)
    await ghBoard(fs, SCRIPTS, t.dir, t.bin).setState('627', 'Review')
    expect(t.read().member).toBe(true)
    expect(t.read().set).toBe('o2')
  })

  it('throws what the read observed when membership stays unconfirmed; no state written', async () => {
    const t = setup(false, true)
    await expect(ghBoard(fs, SCRIPTS, t.dir, t.bin).setState('627', 'Review')).rejects.toThrow(
      /membership unconfirmed/,
    )
    expect(t.read().set).toBeUndefined()
  })
})
