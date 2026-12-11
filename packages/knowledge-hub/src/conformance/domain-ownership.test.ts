import { fileSystemService } from '@pair/content-ops'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const adoption = join(__dirname, '../../../../.pair/adoption')
const read = (file: string) => fileSystemService.readFileSync(join(adoption, file))
const definitions = (dir: string) =>
  fileSystemService
    .readdirSync(join(adoption, dir))
    .filter(entry => entry.isFile())
    .map(entry => entry.name)
    .filter(file => file.endsWith('.md') && file !== 'README.md' && !file.endsWith('.context.md'))
function section(doc: string, heading: string) {
  const match = doc.split(`## ${heading}\n`)[1]
  if (!match) throw new Error(`Missing section: ${heading}`)
  return match.split(/^## /m)[0]!
}
const contexts = definitions('tech/boundedcontext').map(file => {
  const doc = read('tech/boundedcontext/' + file)
  return { file, doc, name: doc.split('\n')[0]!.replace(/^# | Context$/g, '') }
})

const coverage = contexts.flatMap(({ doc, file, name }) =>
  section(doc, 'Subdomains Covered')
    .split('\n')
    .filter(line => line.startsWith('- '))
    .map(line => ({ title: line.slice(2), owner: file, name })),
)

// #510 AC2/AC4: every registered subdomain has one owner and its map link resolves to it.
it('maps the registered subdomains to exactly the contexts that cover them', () => {
  const expected = definitions('product/subdomain').map(file => {
    const title = read('product/subdomain/' + file)
      .split(' (')[0]!
      .replace(/^# /, '')
    return { file, title }
  })
  const map = read('product/context-map.md')
  const subdomainIndex = read('product/subdomain/README.md')
  const contextIndex = read('tech/boundedcontext/README.md').split(/^### /m)
  const rows = section(map, 'Subdomain Index')
    .split('\n')
    .filter(line => line.startsWith('| ['))
  expect(rows).toHaveLength(expected.length)
  expect(coverage.map(row => row.title).sort()).toEqual(expected.map(row => row.title).sort())
  for (const { title, file } of expected) {
    expect(subdomainIndex).toContain(`[${title}](./${file})`)
    const row = rows.find(line => line.includes(`[${title}](subdomain/${file})`))
    const owner = coverage.find(entry => entry.title === title)!.owner
    const name = contexts.find(context => context.file === owner)!.name
    expect(row, title).toContain(`[${name}](../tech/boundedcontext/${owner})`)
  }
  for (const { file } of contexts) {
    const entry = contextIndex.find(block => block.includes(`(./${file})`))
    const listed = entry?.match(/^- \*\*Subdomains:\*\* (.+)$/m)?.[1]?.split(', ')
    expect(listed?.sort(), file).toEqual(
      coverage
        .filter(row => row.owner === file)
        .map(row => row.title)
        .sort(),
    )
  }
})

const terms = contexts.flatMap(({ name, doc }) =>
  section(doc, 'Ubiquitous Language')
    .split('\n')
    .filter(line => line.startsWith('| ') && !/^\| (Term \||-)/.test(line))
    .map(line => {
      const [, label, definition] = line.split('|').map(cell => cell.trim())
      return {
        name,
        term: label!.replace(/\s*\*\(consumed\)\*$/, ''),
        borrowed: label!.includes('*(consumed)*'),
        definition,
      }
    }),
)

function checkMappedOwners(map: string) {
  for (const heading of ['Glossary', 'Entities']) {
    const rows = section(map, heading)
      .split('\n')
      .filter(line => line.startsWith('|'))
      .slice(2)
    for (const row of rows) {
      const cells = row.split('|')
      const term = cells[1]!.trim()
      const subdomain = cells[cells.length - 2]!.trim()
      if (term === 'Decision record') expect(subdomain, term).toBe('Adoption & Guidelines')
      const owner = terms.find(entry => entry.term === term && !entry.borrowed)
      if (!owner) continue
      expect(coverage.find(entry => entry.title === subdomain)?.name, term).toBe(owner.name)
    }
  }
}

function namesBorrowedOwner(definition: string | undefined, owner: string) {
  const declaration = definition
    ?.replaceAll('**', '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .match(/\b(?:owned by|borrowed from)\s+([^.,;(]+)/i)
  return declaration?.[1]?.trim() === owner
}

// #510 AC3/AC4: vocabulary loans and mapped terms must agree with the sole owner.
it('resolves consumed and mapped terms to their sole owning vocabulary', () => {
  for (const entry of terms) {
    const owners = terms.filter(other => other.term === entry.term && !other.borrowed)
    expect(
      owners.map(owner => owner.name),
      entry.term,
    ).toHaveLength(1)
    if (entry.borrowed) {
      expect(entry.name).not.toBe(owners[0]!.name)
      expect(namesBorrowedOwner(entry.definition, owners[0]!.name), entry.term).toBe(true)
    }
  }
  checkMappedOwners(read('product/context-map.md'))
})

// #510 AC3, PR824-06: the catalog link's visible name identifies the lender.
it('accepts a loan that links the owning context by name', () => {
  const definition = 'Borrowed from [Knowledge & Standards](./knowledge-standards.md).'
  expect(namesBorrowedOwner(definition, 'Knowledge & Standards')).toBe(true)
})

// #510 AC3, PR824-05: consulting the owner's catalog does not declare it as the lender.
it('rejects a loan from the wrong context even when its definition mentions the owner', () => {
  const definition =
    'Borrowed from Integration & Process Standardization. During validation, this context consults the decision catalog maintained by Knowledge & Standards.'
  expect(namesBorrowedOwner(definition, 'Knowledge & Standards')).toBe(false)
})

// PR824-02: changing only an entity’s subdomain must expose the conflicting owner.
it.each(['Code & Documentation Generation', 'Development Tooling Standards'])(
  'rejects a decision record mapped to %s',
  subdomain => {
    const map = read('product/context-map.md').replace(
      /^(\| Decision record \|.*\|) [^|]+\|$/m,
      `$1 ${subdomain} |`,
    )
    expect(() => checkMappedOwners(map)).toThrow(/Decision record/)
  },
)
