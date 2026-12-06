#!/usr/bin/env node

import { crc32, inflateSync } from 'node:zlib'

const todo = 'TODO: attach before/after'
const endMarker = '<!-- pair:screenshots:end -->'
const boundary = /^(?:(<!-- pair:screenshots:end -->)[ \t]*(?:\r?\n(?:\r?\n)?|$)| {0,3}(?:(`{3,}|~{3,})([^\r\n]*)|(#{1,2})[ \t]+([^\r\n]*)))/gm
const maxImageBytes = 16 * 1024 * 1024
const maxRasterBytes = 64 * 1024 * 1024
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex')
const pngChannels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }
const pngDepths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }
// Each Adam7 pass specifies its starting column and row, then the two strides.
const adam7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]

function decodesPng(image) {
  if (!image.subarray(0, 8).equals(pngSignature) || image.length < 33) return false
  if (image.readUInt32BE(8) !== 13 || image.toString('latin1', 12, 16) !== 'IHDR') return false
  const width = image.readUInt32BE(16)
  const height = image.readUInt32BE(20)
  const [depth, color, compression, filter, interlace] = image.subarray(24, 29)
  if (!width || !height || width * height > maxRasterBytes || !pngDepths[color]?.includes(depth)) return false
  if (compression !== 0 || filter !== 0 || interlace > 1) return false

  const data = []
  let hasPalette = false
  let previous
  for (let offset = 8; offset + 12 <= image.length;) {
    const length = image.readUInt32BE(offset)
    const end = offset + 8 + length
    if (end + 4 > image.length || crc32(image.subarray(offset + 4, end)) !== image.readUInt32BE(end)) return false
    const type = image.toString('latin1', offset + 4, offset + 8)
    if (type === 'PLTE') {
      if (hasPalette || data.length || color === 0 || color === 4 || !length || length % 3 || length > 768) return false
      if (color === 3 && length / 3 > 2 ** depth) return false
      hasPalette = true
    } else if (type === 'IDAT') {
      if ((color === 3 && !hasPalette) || (data.length && previous !== 'IDAT')) return false
      data.push(image.subarray(offset + 8, end))
    } else if (type === 'IEND') {
      if (length || !data.length || end + 4 !== image.length) return false
    } else if (offset !== 8 && !/^[a-z][A-Za-z]{3}$/.test(type)) {
      return false
    }
    offset = end + 4
    previous = type
  }
  if (previous !== 'IEND') return false

  const passes = (interlace ? adam7 : [[0, 0, 1, 1]])
    .filter(([x, y]) => x < width && y < height)
    .map(([x, y, dx, dy]) => ({
      stride: 1 + Math.ceil(Math.ceil((width - x) / dx) * depth * pngChannels[color] / 8),
      rows: Math.ceil((height - y) / dy),
    }))
  const size = passes.reduce((total, { stride, rows }) => total + stride * rows, 0)
  if (size > maxRasterBytes) return false
  let raster
  try {
    raster = inflateSync(Buffer.concat(data), { maxOutputLength: size })
  } catch {
    return false
  }
  if (raster.length !== size) return false
  let byte = 0
  for (const { stride, rows } of passes) {
    for (let row = 0; row < rows; row++, byte += stride) {
      if (raster[byte] > 4) return false
    }
  }
  return true
}

function markdownBoundaries(body) {
  const found = []
  let fence
  for (const match of body.matchAll(boundary)) {
    const [line, end, marker, suffix, level, title] = match
    if (marker) {
      if (!fence) fence = marker
      else if (marker[0] === fence[0] && marker.length >= fence.length && !suffix.trim()) fence = undefined
    } else if (!fence) {
      found.push(end
        ? { index: match.index, end: match.index + line.length }
        : { index: match.index, title: level === '##' ? title.replace(/[ \t]+#+[ \t]*$/, '').trim() : '' })
    }
  }
  return found
}

function legacyLength(block) {
  const lines = block.match(/[^\n]*\n|[^\n]+$/g) ?? []
  let index = 1
  const take = pattern => {
    if (lines[index] === undefined || !pattern.test(lines[index].trimEnd())) return false
    index++
    return true
  }
  const blank = /^$/
  take(blank)
  if (take(/^> Conditional — include ONLY when the diff touches UI \(/)) take(blank)
  if (
    /^\|[ \t]*Before[ \t]*\|[ \t]*After[ \t]*\|$/.test(lines[index]?.trimEnd()) &&
    /^\|[ \t]*:?-{3,}:?[ \t]*\|[ \t]*:?-{3,}:?[ \t]*\|$/.test(lines[index + 1]?.trimEnd())
  ) {
    index += 2
    take(/^\|(?:\\.|[^|\\])*\|(?:\\.|[^|\\])*\|$/)
    take(blank)
  }
  if (lines[index]?.trimEnd() === todo) {
    index++
    take(blank)
  }
  if (take(/^Replay: (`+)(?!`).*?\1$/)) take(blank)
  return lines.slice(0, index).join('').length
}

function withScreenshots(body, section) {
  const blocks = markdownBoundaries(body)
  let cursor = 0
  let updated = ''
  let found = false
  for (const [index, block] of blocks.entries()) {
    if (block.title !== 'Screenshots') continue
    updated += body.slice(cursor, block.index)
    if (!found) updated += section
    found = true
    const next = blocks[index + 1]
    cursor = next?.end ?? block.index + legacyLength(body.slice(block.index, next?.index))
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
      const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
      if (!reader || !type?.startsWith('image/')) return { error: 'response has no image' }
      if (type !== 'image/png') return { error: 'expected a PNG capture' }
      const chunks = []
      let size = 0
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        size += chunk.value.byteLength
        if (size > maxImageBytes) return { error: 'image exceeds 16 MiB' }
        chunks.push(chunk.value)
      }
      if (!decodesPng(Buffer.concat(chunks, size))) {
        return { error: 'image could not be decoded' }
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
