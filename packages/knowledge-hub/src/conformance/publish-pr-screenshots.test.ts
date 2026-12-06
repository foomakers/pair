import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const renderer = resolve('dataset/.skills/capability/publish-pr/scripts/screenshots.mjs')
const imageHost = 'https://captures.example.test'
const base = { sha: 'a'.repeat(40), url: `${imageHost}/base.png` }
const head = { sha: 'b'.repeat(40), url: `${imageHost}/head.png` }
const replay = 'bash apps/website/playwright/replay-563/replay.sh'
const pair = { base, head, replay }
const replacement = {
  base: { sha: 'c'.repeat(40), url: `${imageHost}/next-base.png` },
  head: { sha: 'd'.repeat(40), url: `${imageHost}/next-head.png` },
  replay,
}
const baseMissing = { sha: base.sha, error: 'build failed' }
const headMissing = { sha: head.sha, error: 'capture timed out' }
const broken = { sha: head.sha, url: `${imageHost}/gone.png` }
const truncated = { sha: head.sha, url: `${imageHost}/truncated.png` }
const corrupt = { sha: head.sha, url: `${imageHost}/corrupt.png` }
const todo = 'TODO: attach before/after'
const heading = /^## Screenshots[ \t]*$/gm

const before = '## Summary\r\n\r\nReviewer: café.  \r\n\r\n'
const after = '## Quality Assurance\r\n\r\n- [x] Reviewed\t\r\n\r\n'
const draft = before + after
const legacySection =
  '## Screenshots\n\n| Before | After |\n| --- | --- |\n| Previous base | Previous head |\n\n'
const legacy = before + legacySection + after

type Capture = { sha: string; url: string } | { sha: string; error: string }
type Evidence = { base: Capture; head: Capture; replay: string }

// The CLI runs unchanged. Only the external image response is substituted.
const imageResponses = `
  const statuses = ${JSON.stringify({
    [base.url]: 200,
    [head.url]: 200,
    [replacement.base.url]: 200,
    [replacement.head.url]: 200,
    [broken.url]: 404,
    [truncated.url]: 200,
    [corrupt.url]: 200,
  })}
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    const status = statuses[url]
    if (!status) throw new Error('Unexpected image request: ' + url)
    const options = { status, headers: { 'content-type': status === 200 ? 'image/png' : 'text/plain' } }
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQMgkDAAD4AJ3MaiF4AAAAAElFTkSuQmCC', 'base64')
    const image = url === ${JSON.stringify(truncated.url)}
      ? png.subarray(0, 41)
      : url === ${JSON.stringify(corrupt.url)}
        ? Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAB0lEQVRjb3JydXB0YuONAwAAAABJRU5ErkJggg==', 'base64')
        : png
    return new Response(method === 'HEAD' ? null : status === 200 ? image : 'Not Found', options)
  }
`

function render(body: string, uiTouched: boolean, evidence?: Evidence): string {
  const preload = `data:text/javascript,${encodeURIComponent(imageResponses)}`
  const result = spawnSync(process.execPath, ['--import', preload, renderer], {
    input: JSON.stringify({ body, uiTouched, evidence }),
    encoding: 'utf8',
  })
  expect(result.status, result.stderr).toBe(0)
  return result.stdout
}

function tableCells(body: string): [string, string] {
  expect([...body.matchAll(heading)]).toHaveLength(1)
  const section = body.split(/^## /m).find(part => /^Screenshots[ \t]*\r?\n/.test(part))
  const row = section?.match(
    /^\|\s*Before\s*\|\s*After\s*\|[^\n]*\n[^\n]*\n\|([^|\n]*)\|([^|\n]*)\|/m,
  )
  expect(row, 'missing before/after table row').toBeTruthy()
  return [row![1]!, row![2]!]
}

function expectImage(cell: string, capture: { sha: string; url: string }) {
  expect(cell).toContain(capture.sha)
  const images = [...cell.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map(match => match[1])
  expect(images).toEqual([capture.url])
}

describe('PR screenshot publication (#803)', () => {
  // AC1: the table associates each image with its captured revision and includes a replay command.
  it('renders the base and head images with their own SHAs and the replay command', () => {
    const body = render(draft, true, pair)
    const [beforeCell, afterCell] = tableCells(body)

    expectImage(beforeCell, base)
    expectImage(afterCell, head)
    expect(body).toContain(replay)
    expect(body).not.toContain(todo)
  })

  // AC3: the existing UI decision controls both paths, even when evidence was supplied.
  it.each([
    ['new description', draft],
    ['existing description', legacy],
  ])('omits Screenshots from a non-UI %s', (_name, input) => {
    expect(render(input, false, pair)).toBe(draft)
  })

  // AC4: a capture error is reported on its own side, without copying the usable capture.
  it.each([
    { name: 'base missing', evidence: { ...pair, base: baseMissing } },
    { name: 'head missing', evidence: { ...pair, head: headMissing } },
    { name: 'both missing', evidence: { ...pair, base: baseMissing, head: headMissing } },
  ])('renders the available evidence and explains $name', ({ evidence }) => {
    const body = render(draft, true, evidence)
    const [beforeCell, afterCell] = tableCells(body)

    expect(body).toContain(todo)
    if ('error' in evidence.base) {
      expect(beforeCell).toContain(evidence.base.error)
      expect(beforeCell).not.toContain('![')
    } else {
      expectImage(beforeCell, evidence.base)
    }
    if ('error' in evidence.head) {
      expect(afterCell).toContain(evidence.head.error)
      expect(afterCell).not.toContain('![')
    } else {
      expectImage(afterCell, evidence.head)
    }
  })

  // AC4, PR809-01: an image response with truncated or corrupt pixels is unusable.
  it.each([
    ['missing', broken, 'HTTP 404'],
    ['truncated', truncated, 'image could not be decoded'],
    ['corrupt', corrupt, 'image could not be decoded'],
  ])('reports a %s head image and renders only the base image', (_name, capture, reason) => {
    const body = render(draft, true, { ...pair, head: capture })
    const [beforeCell, afterCell] = tableCells(body)

    expect(body).toContain(todo)
    expectImage(beforeCell, base)
    expect(afterCell).toContain(`Head unavailable (${reason})`)
    expect(afterCell).not.toContain('![')
  })

  it('keeps the TODO for a UI diff without an evidence handoff', () => {
    const body = render(draft, true)

    expect([...body.matchAll(heading)]).toHaveLength(1)
    expect(body).toContain(todo)
    expect(body).not.toContain('![')
  })

  // AC5: repeated and replacement publication keep one table and preserve other bytes.
  it('publishes identical evidence without changing the existing description', () => {
    const published = render(legacy, true, pair)
    const refreshed = render(published, true, pair)

    expect([...refreshed.matchAll(heading)]).toHaveLength(1)
    expect(refreshed).toBe(published)
  })

  it('replaces stale captures and preserves the reviewer text on both sides', () => {
    const published = render(legacy, true, pair)
    const updated = render(published, true, replacement)
    const [beforeCell, afterCell] = tableCells(updated)

    expectImage(beforeCell, replacement.base)
    expectImage(afterCell, replacement.head)
    expect(updated).not.toContain(base.url)
    expect(updated).not.toContain(head.url)
    expect(updated).not.toContain(base.sha)
    expect(updated).not.toContain(head.sha)
    expect(updated.slice(0, before.length)).toBe(before)
    expect(updated.slice(-after.length)).toBe(after)
  })

  // AC5, PR809-02: terminal legacy screenshots do not own the following Markdown.
  it.each([
    ['replacing', true],
    ['removing', false],
  ])('preserves a trailing reviewer reference when %s legacy screenshots', (_action, uiTouched) => {
    const summary = before + '[Review notes][review]\r\n\r\n'
    const reviewerText =
      '[review]: https://example.test/notes\r\n\r\nFollow-up from the reviewer.  \r\n'
    const expected = render(summary, uiTouched, pair) + reviewerText

    expect(render(summary + legacySection + reviewerText, uiTouched, pair)).toBe(expected)
  })

  // AC5, PR809-02: a fenced marker is reviewer content, including the surrounding prose.
  it.each([
    ['replacing', true],
    ['removing', false],
  ])('preserves a trailing fenced excerpt when %s legacy screenshots', (_action, uiTouched) => {
    const reviewerText = [
      'Follow-up from the reviewer.  ',
      '',
      '```markdown',
      '<!-- pair:screenshots:end -->',
      '```',
      '',
      'Keep this note too.',
      '',
    ].join('\r\n')
    const expected = render(before, uiTouched, replacement) + reviewerText

    expect(render(before + legacySection + reviewerText, uiTouched, replacement)).toBe(expected)
  })
})
