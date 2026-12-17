import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// PR #865: the CI test suite must use the local gate's Turbo concurrency limit.
test('CI runs the full Turbo test suite with concurrency 1', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8')
  const packageJson = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'))
  const command = workflow.match(/- name: Run tests\s*\n\s*run: ([^\n]+)/)?.[1].trim()
  const effective = command === 'pnpm test' ? packageJson.scripts.test : command
  assert.match(effective ?? '', /^(?:pnpm\s+)?turbo\s+(?:run\s+)?test\s+--concurrency(?:=|\s+)1\s*$/)
})
