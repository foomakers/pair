#!/usr/bin/env node

const todo = 'TODO: attach before/after'
const endMarker = '<!-- pair:screenshots:end -->'
const markedEnd = /^<!-- pair:screenshots:end -->[ \t]*(?:\r?\n(?:\r?\n)?|$)/m

function headings(body) {
  const found = []
  let fence
  for (const match of body.matchAll(/^ {0,3}(?:(`{3,}|~{3,})([^\r\n]*)|(#{1,2})[ \t]+([^\r\n]*))/gm)) {
    const [, marker, suffix, level, title] = match
    if (marker) {
      if (!fence) fence = marker
      else if (marker[0] === fence[0] && marker.length >= fence.length && !suffix.trim()) fence = undefined
    } else if (!fence) {
      found.push({ index: match.index, title: level === '##' ? title.replace(/[ \t]+#+[ \t]*$/, '').trim() : '' })
    }
  }
  return found
}

function withScreenshots(body, section) {
  const blocks = headings(body)
  let cursor = 0
  let updated = ''
  let found = false
  for (const [index, block] of blocks.entries()) {
    if (block.title !== 'Screenshots') continue
    updated += body.slice(cursor, block.index)
    if (!found) updated += section
    found = true
    const limit = blocks[index + 1]?.index ?? body.length
    const end = markedEnd.exec(body.slice(block.index, limit))
    cursor = end ? block.index + end.index + end[0].length : limit
  }
  if (found) return updated + body.slice(cursor)
  if (!section) return body

  const insertion = blocks.find(block => block.title === 'Quality Assurance')?.index ?? body.length
  const prefix = body.slice(0, insertion)
  const separator = prefix && !prefix.endsWith('\n') ? (body.match(/\r?\n/)?.[0] ?? '\n') : ''
  return prefix + separator + section + body.slice(insertion)
}

function escapeCell(text) {
  return text.replace(/\s+/g, ' ').trim().replace(/[&<>|]/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '|': '&#124;',
  })[char]).replace(/[\\`*_\[\]~]/g, '\\$&')
}

async function checkCapture(capture) {
  if (capture?.error) return { error: capture.error }
  if (!capture?.url) return { error: 'no capture supplied' }
  if (!/^[\da-f]{7,64}$/i.test(capture.sha ?? '')) return { error: 'invalid capture SHA' }

  if (!URL.canParse(capture.url)) return { error: 'invalid image URL' }
  const url = new URL(capture.url)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    return { error: 'invalid image URL' }
  }
  try {
    const response = await fetch(url.href, { signal: AbortSignal.timeout(10_000) })
    const reader = response.body?.getReader()
    try {
      if (!response.ok) return { error: `HTTP ${response.status}` }
      const type = response.headers.get('content-type')?.toLowerCase()
      if (!reader || !type?.startsWith('image/') || (await reader.read()).done) {
        return { error: 'response has no image' }
      }
    } finally {
      await reader?.cancel()
    }
  } catch (error) {
    return { error: error.name === 'TimeoutError' ? 'image check timed out' : 'image request failed' }
  }
  return { sha: capture.sha, url: url.href.replace(/[()|]/g, char => `%${char.charCodeAt(0).toString(16)}`) }
}

function renderCell(side, capture) {
  if (capture.error) return `${side} unavailable (${escapeCell(capture.error)})`
  return `\`${capture.sha}\`<br>![${side}](${capture.url})`
}

function codeSpan(command) {
  const backticks = Math.max(0, ...(command.match(/`+/g) ?? []).map(run => run.length))
  const delimiter = '`'.repeat(backticks + 1)
  const padding = backticks ? ' ' : ''
  return `${delimiter}${padding}${command}${padding}${delimiter}`
}

async function render(body, uiTouched, evidence) {
  if (!uiTouched) return withScreenshots(body, '')

  const [base, head] = await Promise.all([checkCapture(evidence?.base), checkCapture(evidence?.head)])
  const lines = [
    '## Screenshots',
    '',
    '|Before|After|',
    '|---|---|',
    `|${renderCell('Base', base)}|${renderCell('Head', head)}|`,
  ]
  if (base.error || head.error) lines.push('', todo)
  if (evidence?.replay) lines.push('', `Replay: ${codeSpan(evidence.replay)}`)

  const newline = body.match(/\r?\n/)?.[0] ?? '\n'
  lines.push('', endMarker, '', '')
  return withScreenshots(body, lines.join(newline))
}

let input = ''
process.stdin.setEncoding('utf8')
for await (const chunk of process.stdin) input += chunk
const { body, uiTouched, evidence } = JSON.parse(input)
process.stdout.write(await render(body, uiTouched, evidence))
