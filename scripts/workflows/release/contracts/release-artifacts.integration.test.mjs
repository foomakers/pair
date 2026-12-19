import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, cpSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const source = resolve('.')
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'pair-release-'))
  mkdirSync(join(root, 'scripts/workflows'), { recursive: true })
  cpSync(join(source, 'scripts/workflows/release'), join(root, 'scripts/workflows/release'), { recursive: true })
  mkdirSync(join(root, 'apps/website/content/docs'), { recursive: true })
  cpSync(join(source, 'apps/website/content/docs/whats-new.mdx'), join(root, 'apps/website/content/docs/whats-new.mdx'))
  writeFileSync(join(root, 'package.json'), '{}')
  mkdirSync(join(root, 'pair-cli-manual-fixture'))
  writeFileSync(join(root, 'pair-cli-manual-fixture/package.json'), '{"name":"fixture","version":"0.1.0"}')
  writeFileSync(join(root, 'pair-cli-manual-fixture/README.md'), '# Existing package information\n')
  assert.equal(spawnSync('zip', ['-qr', 'fixture.zip', 'pair-cli-manual-fixture'], { cwd: root }).status, 0)
  return root
}
function run(root, script, args, env = {}) {
  return spawnSync('bash', [join(root, 'scripts/workflows/release', script), ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } })
}
function ordered(s) {
  const indices = ['## What is pair', "## What's new", '## Getting started'].map((x) => s.indexOf(x))
  assert.ok(indices[0] >= 0 && indices[0] < indices[1] && indices[1] < indices[2])
  assert.match(s, /npm install -g @foomakers\/pair-cli/)
  assert.match(s, /pair-cli install/)
  assert.match(s, /\/pair-next/)
}
test('AC2 AC3 AC5: packed README contains release introduction and original information', () => {
  const root = fixture()
  try {
    const result = run(root, 'create-registry-tgz.sh', ['0.6.1', join(root, 'fixture.zip')])
    assert.equal(result.status, 0, result.stderr)
    const readme = spawnSync('tar', ['-xOzf', join(root, 'release/pair-cli-0.6.1.tgz'), 'package/README.md'], { encoding: 'utf8' })
    assert.equal(readme.status, 0, readme.stderr)
    ordered(readme.stdout)
    assert.match(readme.stdout, /Existing package information/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
test('AC4: missing heading stops package creation', () => {
  const root = fixture()
  try {
    const result = run(root, 'create-registry-tgz.sh', ['99.99.0', join(root, 'fixture.zip')])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr + result.stdout, /v99\.99/)
    assert.equal(existsSync(join(root, 'release/pair-cli-99.99.0.tgz')), false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
test('AC1 AC3 AC5: GitHub notes start with introduction and preserve artifacts', () => {
  const root = fixture()
  try {
    mkdirSync(join(root, 'bin'))
    writeFileSync(join(root, 'bin/gh'), '#!/bin/bash\nif [[ "$1 $2" == "release view" ]]; then exit 1; fi\nif [[ "$1 $2" == "release create" ]]; then while [[ $# -gt 0 ]]; do if [[ "$1" == "--notes-file" ]]; then cp "$2" "$CAPTURE"; break; fi; shift; done; exit 0; fi\nexit 0\n', { mode: 0o755 })
    run(root, 'create-github-release.sh', ['v0.6.0'], { GH_TOKEN: 'test', PATH: join(root, 'bin') + ':' + process.env.PATH, CAPTURE: join(root, 'notes') })
    const notes = readFileSync(join(root, 'notes'), 'utf8')
    ordered(notes)
    assert.match(notes, /pair-cli-manual/)
    assert.match(notes, /knowledge-base/)
    assert.match(notes, /checksum/i)
    assert.match(notes, /https:\/\/github\.com\/foomakers\/pair\/blob\/main\/RELEASE\.md/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
test('AC3: GitHub release accepts uppercase V tags', () => {
  const root = fixture()
  try {
    const result = run(root, 'create-github-release.sh', ['--dry-run', 'V0.6.1'])
    assert.doesNotMatch(result.stderr, /Expected a release version/)
    assert.match(result.stdout, /Checking if release V0\.6\.1/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
test('F5: prerelease publication preserves the tag in both introductions', () => {
  for (const tag of ['V0.6.0-pre.5', '0.6.0-pre.5', 'v0.6.0-pre.5']) {
    const root = fixture()
    try {
      const packed = run(root, 'create-registry-tgz.sh', ['0.6.0-pre.5', join(root, 'fixture.zip'), tag])
      assert.equal(packed.status, 0, packed.stderr)
      const readme = spawnSync('tar', ['-xOzf', join(root, 'release/pair-cli-0.6.0-pre.5.tgz'), 'package/README.md'], { encoding: 'utf8' }).stdout
      mkdirSync(join(root, 'bin'))
      writeFileSync(join(root, 'bin/gh'), '#!/bin/bash\nif [[ "$1 $2" == "release view" ]]; then exit 1; fi\nif [[ "$1 $2" == "release create" ]]; then while [[ $# -gt 0 ]]; do if [[ "$1" == "--notes-file" ]]; then cp "$2" "$CAPTURE"; break; fi; shift; done; fi\nexit 0\n', { mode: 0o755 })
      run(root, 'create-github-release.sh', [tag], { GH_TOKEN: 'test', PATH: join(root, 'bin') + ':' + process.env.PATH, CAPTURE: join(root, 'notes') })
      const url = `https://github.com/foomakers/pair/releases/download/${tag}/pair-cli-0.6.0-pre.5.tgz`
      assert.ok(readme.includes(url), tag)
      assert.ok(readFileSync(join(root, 'notes'), 'utf8').includes(url), tag)
    } finally { rmSync(root, { recursive: true, force: true }) }
  }
})
