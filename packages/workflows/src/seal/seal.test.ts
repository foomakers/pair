import { createHash } from 'node:crypto'
import { checkSeal } from '.'

const hash = (content: string) => createHash('sha256').update(content).digest('hex')
const files: Record<string, string> = { 'a.test.ts': 'expect(1).toBe(2)\n', 'b.test.ts': 'x\n' }
const seal = JSON.stringify(Object.fromEntries(Object.entries(files).map(([f, c]) => [f, hash(c)])))
const read =
  (overrides: Record<string, string | undefined> = {}) =>
  (file: string) =>
    file in overrides ? overrides[file] : files[file]

describe('fix-tdd seal (#711 AC-4)', () => {
  it('passes when every sealed test file is byte-identical', () => {
    expect(checkSeal(seal, read())).toEqual({ status: 'ok' })
  })

  it('fails naming the file whose bytes changed', () => {
    expect(checkSeal(seal, read({ 'b.test.ts': 'x changed\n' }))).toEqual({
      status: 'modified',
      file: 'b.test.ts',
    })
  })

  it('passes for a non-UTF-8 file whose bytes are unchanged', () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0x00, 0x80])
    const sealed = JSON.stringify({
      'bin.test.ts': createHash('sha256').update(bytes).digest('hex'),
    })
    expect(checkSeal(sealed, () => bytes)).toEqual({ status: 'ok' })
  })

  it('fails naming the file that was deleted', () => {
    expect(checkSeal(seal, read({ 'a.test.ts': undefined }))).toEqual({
      status: 'modified',
      file: 'a.test.ts',
    })
  })

  it('fails seal-missing when no seal file exists', () => {
    expect(checkSeal(undefined, read())).toEqual({ status: 'seal-missing' })
  })

  it('passes vacuously for an empty seal (no testable finding)', () => {
    expect(checkSeal('{}', read())).toEqual({ status: 'ok' })
  })

  it('refuses a seal that is not a JSON object of file hashes', () => {
    expect(checkSeal('[1]', read()).status).toBe('seal-invalid')
    expect(checkSeal('{not json', read()).status).toBe('seal-invalid')
  })
})
