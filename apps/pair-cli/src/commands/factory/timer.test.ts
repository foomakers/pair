import { describe, expect, it } from 'vitest'
import { fitTimerPath, installedTimer, timerEntry } from './timer'

const settings = {
  main: '/repo',
  path: '/opt/bin:/usr/bin',
  cli: '/opt/pair/cli.js',
  log: '/repo/work/timer.log',
  interval: 5,
}

describe('timer entry (#929 AC1)', () => {
  it('runs tick from the main checkout with the captured PATH and appends to the log', () => {
    expect(timerEntry(settings)).toBe(
      `*/5 * * * * cd '/repo' && export USER="$LOGNAME" PATH='/opt/bin:/usr/bin' && node '/opt/pair/cli.js' factory tick >> '/repo/work/timer.log' 2>&1 # pair-factory-tick:816fc349d3fa`,
    )
  })

  it('uses a custom interval and the selected factory', () => {
    const entry = timerEntry({ ...settings, interval: 59, factory: '/repo/demo.yaml' })
    expect(entry).toMatch(/^\*\/59 \* \* \* \* cd /)
    expect(entry).toContain("factory tick --factory '/repo/demo.yaml' >>")
  })

  it('escapes quotes for the shell and percent signs for cron', () => {
    const entry = timerEntry({ ...settings, main: `/it's 100% "mine"` })
    expect(entry).toContain(`cd '/it'\\''s 100'\\%' "mine"' &&`)
    expect(entry.endsWith('# pair-factory-tick:8bc9e26d6518')).toBe(true)
  })

  it.each(['/new\nline', '/back\\slash'])('refuses a path cron cannot carry: %j', main => {
    expect(() => timerEntry({ ...settings, main })).toThrow(/line break or backslash/)
  })
})

describe('captured PATH (#929 AC4)', () => {
  const entryFor = (path: string) => timerEntry({ ...settings, path })

  it('keeps every directory in order when the entry fits', () => {
    expect(fitTimerPath(['/a', '/b', '/c'], new Set(['/c']), entryFor)).toEqual({
      path: '/a:/b:/c',
      omitted: [],
    })
  })

  it('keeps tool directories when the entry exceeds the cron line limit', () => {
    const long = ['x', 'y'].map(name => `/${name.repeat(600)}`)
    expect(fitTimerPath([...long, '/tools'], new Set(['/tools']), entryFor)).toEqual({
      path: `${long[0]}:/tools`,
      omitted: [long[1]],
    })
  })

  it('refuses when the tool directories alone exceed the limit', () => {
    const long = `/${'x'.repeat(1000)}`
    expect(() => fitTimerPath([long], new Set([long]), entryFor)).toThrow(/998/)
  })
})

describe('installed timer check (#929 T-3)', () => {
  const own = timerEntry({ ...settings, interval: 10 })
  const other = timerEntry({ ...settings, main: '/other' })

  it.each([
    ['this repository', `${other}\n${own}\n`, { entry: own, interval: 10 }],
    ['only another repository', `${other}\n`, undefined],
    ['a disabled entry', `# ${own}\n`, undefined],
    ['an empty crontab', '', undefined],
  ])('reports %s', (_, crontab, expected) => {
    expect(installedTimer('/repo', crontab)).toEqual(expected)
  })
})
