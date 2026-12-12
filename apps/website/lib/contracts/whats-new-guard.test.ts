import { assert, describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { resolve as resolveTestDir } from 'node:path'

const TEST_DIR = resolveTestDir(__dirname, '..')

const root = resolve(TEST_DIR, '../../..')

describe("#562 What's new + CHANGELOG guards", () => {
  it('whats-new has exactly one link per list item', () => {
    const src = readFileSync(resolve(root, 'apps/website/content/docs/whats-new.mdx'), 'utf8')
    const body = src.split(/\nNext: /)[0]
    const items = body.split(/\n(?=\d+\. )/).slice(1)
    expect(items.length).toBeGreaterThan(0)
    for (const i of items) expect(i.match(/\]\(\/docs\//g)).toHaveLength(1)
  })

  it('no CLI fixed-group CHANGELOG has a "## 0.5.0" heading', () => {
    const { fixed }: { fixed: string[][] } = JSON.parse(
      readFileSync(resolve(root, '.changeset/config.json'), 'utf8'),
    )
    const group = fixed.find(names => names.includes('@pair/pair-cli'))
    assert.isDefined(group, 'Missing Changesets fixed group for @pair/pair-cli')

    const changelogs = new Map<string, string>()
    for (const dir of ['apps', 'packages', 'tools']) {
      for (const entry of readdirSync(resolve(root, dir))) {
        const path = resolve(root, dir, entry)
        const manifest = resolve(path, 'package.json')
        if (!existsSync(manifest)) continue
        const { name } = JSON.parse(readFileSync(manifest, 'utf8'))
        changelogs.set(name, resolve(path, 'CHANGELOG.md'))
      }
    }

    for (const name of group) {
      const file = changelogs.get(name)
      assert.isDefined(file, `Missing workspace package for ${name}`)
      if (existsSync(file)) expect(readFileSync(file, 'utf8'), file).not.toMatch(/^## 0\.5\.0\b/m)
    }
  })
})
