import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { execFileSync, spawnSync } from 'node:child_process'

const script = 'scripts/workflows/release/release-intro.mjs'

// Card #853 AC1–AC4: exact major/minor docs entry on all releases.
for (const version of ['0.6.0', '0.6.1', '0.6.0-pre.5']) {
  test(`release introduction for ${version}`, () => {
    const output = execFileSync('node', [script, version], { encoding: 'utf8' })
    const intro = output.indexOf('## What is pair')
    const news = output.indexOf("## What's new")
    const start = output.indexOf('## Getting started')
    assert.ok(intro >= 0 && intro < news && news < start)
    assert.match(output, /Every run is a YAML workflow/)
    assert.doesNotMatch(output, /Hand a card to pair, get back a reviewed pull request/)
    assert.match(output, /https:\/\/[^\s)]+\/docs\/guides\/create-workflow/)
    assert.doesNotMatch(output, /\]\(\/docs\//)
  })
}

test('quickstart installs the exact stable or prerelease version', () => {
  const stable = execFileSync('node', [script, 'V0.6.1'], { encoding: 'utf8' })
  assert.ok(stable.includes('npm install -g @foomakers/pair-cli@0.6.1'))
  const prerelease = execFileSync('node', [script, 'v0.6.0-pre.5'], { encoding: 'utf8' })
  assert.ok(prerelease.includes('npm install -g https://github.com/foomakers/pair/releases/download/v0.6.0-pre.5/pair-cli-0.6.0-pre.5.tgz'))
})

test('missing version fails with expected heading', () => {
  const result = spawnSync('node', [script, '99.42.1'], { encoding: 'utf8' })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /v99\.42/)
})
