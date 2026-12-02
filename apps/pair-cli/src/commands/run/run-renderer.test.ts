import { describe, it, expect, afterEach, vi } from 'vitest'
import { EventEmitter } from 'events'
import {
  cardLine,
  createConsoleSink,
  displayId,
  routeConsoleTo,
  type CardView,
  ANSI_SEQUENCE,
} from './run-renderer'

const ANSI = ANSI_SEQUENCE
const CURSOR_UP = new RegExp(`${String.fromCharCode(27)}\\[\\d+F`)
const strip = (s: string) => s.replace(ANSI, '')

class FakeOut extends EventEmitter {
  chunks: string[] = []
  constructor(
    public isTTY: boolean,
    public columns: number | undefined,
  ) {
    super()
  }
  write(s: string) {
    this.chunks.push(s)
    return true
  }
  get text() {
    return this.chunks.join('')
  }
  /** What a terminal would show: the last frame's rows (after the last cursor-up + clear). */
  get screen() {
    return strip(this.text.split(CURSOR_UP).at(-1)!).split('\n').filter(Boolean)
  }
}

const T0 = 1_000_000
const running: CardView = {
  id: '573',
  title: 'pair run live progress',
  stage: 'implement',
  startedAt: T0,
}

describe('cardLine — pure over (card, columns, color, now)', () => {
  it('renders icon · id · title · stage · PR · elapsed', () => {
    const line = cardLine({ ...running, pr: 41 }, { columns: 120, color: false, now: T0 + 65_000 })
    expect(line).toBe('⠋ #573 · pair run live progress · implement · PR #41 · 01:05')
  })

  it('a terminal outcome replaces the spinner: ✔ merged, ⏸ awaiting-human, ⚠ escalated, ✖ failed + reason', () => {
    const at = { columns: 200, color: false, now: T0 }
    expect(cardLine({ ...running, status: 'merged', endedAt: T0 }, at)).toMatch(
      /^✔ #573 .* merged · 00:00$/,
    )
    expect(cardLine({ ...running, status: 'awaiting-human', endedAt: T0 }, at)).toMatch(
      /^⏸ .* awaiting-human/,
    )
    expect(cardLine({ ...running, status: 'escalated', endedAt: T0 }, at)).toMatch(
      /^⚠ .* escalated/,
    )
    expect(
      cardLine({ ...running, status: 'failed-implement', reason: 'gate red', endedAt: T0 }, at),
    ).toMatch(/^✖ .* failed-implement: gate red/)
  })

  it('US-592 AC-2: skipped root shows a neutral mark and its reason', () => {
    expect(
      cardLine(
        { ...running, status: 'skipped', reason: 'prepare-needs-human', endedAt: T0 },
        { columns: 120, color: false, now: T0 },
      ),
    ).toMatch(/^– #573 .* skipped: prepare-needs-human/)
  })

  it('truncates the title to the width, and drops it first when id + stage do not fit', () => {
    const narrow = cardLine(running, { columns: 40, color: false, now: T0 })
    expect(narrow.length).toBeLessThanOrEqual(40)
    expect(narrow).toContain('…')
    expect(narrow).toContain('implement')
    const tiny = cardLine(running, { columns: 26, color: false, now: T0 })
    expect(tiny).toBe('⠋ #573 · implement · 00:00')
  })

  it('non-numeric ids render unchanged; numeric ones get #', () => {
    expect(displayId('ENG-12')).toBe('ENG-12')
    expect(displayId('573')).toBe('#573')
  })

  it.each([
    [undefined, 36],
    ['awaiting-human', '38;5;208'],
    ['failed', 31],
    ['merged', 32],
  ])('colors the entire %s row only when asked (#761)', (status, code) => {
    const card = { ...running, status }
    for (const columns of [12, 80]) {
      const plain = cardLine(card, { columns, color: false, now: T0 })
      expect(plain).not.toMatch(ANSI)
      expect(cardLine(card, { columns, color: true, now: T0 })).toBe(
        `\x1b[${code}m${plain}\x1b[39m`,
      )
    }
  })
})

describe('console sink — TTY: one line per card, rewritten in place (AC2)', () => {
  let sink: ReturnType<typeof createConsoleSink> | undefined
  afterEach(() => sink?.finish())

  it('rewrites the card line on each stage change instead of appending', () => {
    const out = new FakeOut(true, 100)
    sink = createConsoleSink({
      out,
      err: out,
      mode: 'live',
      color: false,
      now: () => T0,
      ticker: false,
    })
    sink.event({ event: 'card-start', card: '573', title: 'Live' })
    sink.event({ event: 'stage', card: '573', stage: 'implement' })
    sink.event({ event: 'stage', card: '573', stage: 'review', pr: 41 })
    expect(out.screen).toEqual(['⠋ #573 · Live · review · PR #41 · 00:00'])
    // rows are drawn with auto-wrap off: an over-wide row is clipped, never wrapped into an extra line
    const frame = out.chunks.at(-1)!
    expect(frame.indexOf('\x1b[?7l')).toBeLessThan(frame.indexOf('Live'))
    expect(frame.endsWith('\x1b[?7h')).toBe(true)
  })

  it('--parallel: three cards keep three cursor-addressed rows, never interleaved', () => {
    const out = new FakeOut(true, 100)
    sink = createConsoleSink({
      out,
      err: out,
      mode: 'live',
      color: false,
      now: () => T0,
      ticker: false,
    })
    for (const id of ['1', 'ENG-2', '3'])
      sink.event({ event: 'card-start', card: id, title: `t${id}` })
    sink.event({ event: 'stage', card: 'ENG-2', stage: 'fix 1/3' })
    sink.event({ event: 'card-end', card: '1', status: 'merged' })
    expect(out.screen).toEqual([
      '✔ #1 · t1 · merged · 00:00',
      '⠋ ENG-2 · tENG-2 · fix 1/3 · 00:00',
      '⠋ #3 · t3 · 00:00',
    ])
  })

  it('a log line goes ABOVE the live rows, which are redrawn under it', () => {
    const out = new FakeOut(true, 100)
    sink = createConsoleSink({
      out,
      err: out,
      mode: 'live',
      color: false,
      now: () => T0,
      ticker: false,
    })
    sink.event({ event: 'card-start', card: '1', title: 'a' })
    sink.log('  Iteration 1 ended')
    expect(strip(out.text.split('\x1b[1F').at(-1)!)).toBe('  Iteration 1 ended\n⠋ #1 · a · 00:00\n')
  })

  it('plain: the loop iteration line is ONE status row under the cards, replaced, never appended', () => {
    const out = new FakeOut(true, 100)
    sink = createConsoleSink({
      out,
      err: out,
      mode: 'live',
      color: false,
      now: () => T0,
      ticker: false,
      plain: true,
    })
    sink.event({ event: 'card-start', card: '1', title: 'a' })
    sink.log('  Checking for cards: pair-next --root 578')
    expect(out.screen).toEqual(['⠋ #1 · a · 00:00', '  Checking for cards (--root 578)…'])
    sink.log('  Iteration 1/6: selected 2 · skipped none · ran #1 failed · next iteration')
    sink.log('  Iteration 2/6: selected 2 · skipped none · ran none · waiting 10m')
    expect(out.screen).toEqual(['⠋ #1 · a · 00:00', '  Waiting for new cards — next check in 10m'])
  })

  it('plain: a card note is the card row detail, never a new line; a bare exit code ends with the last note', () => {
    const out = new FakeOut(true, 140)
    sink = createConsoleSink({
      out,
      err: out,
      mode: 'live',
      color: false,
      now: () => T0,
      ticker: false,
      plain: true,
    })
    sink.event({ event: 'card-start', card: '577', title: 'Linear' })
    sink.log(
      '  [#577]   Stage verify:r0 — process success, handoff advanced — final: verdict=CHANGES-REQUESTED',
    )
    expect(out.screen).toEqual(['⠋ #577 · Linear · review: changes requested · 00:00'])
    sink.log('  [#577] human decision requested by the review')
    sink.event({ event: 'card-end', card: '577', status: 'escalate', reason: 'exit 1' })
    expect(strip(out.text)).not.toContain('\n  #577')
    expect(out.screen.at(-1)).toBe(
      '✖ #577 · Linear · escalate: human decision requested by the review · 00:00',
    )
  })

  it('replaces batch context below its card and clears it on resume', () => {
    const out = new FakeOut(true, 100)
    sink = createConsoleSink({
      out,
      err: out,
      mode: 'live',
      color: false,
      ticker: false,
      plain: true,
    })
    sink.event({ event: 'card-start', card: '750' })
    sink.event({ event: 'card-start', card: '710' })
    sink.log('[750]   Warning: workflow changed')
    sink.log('[750]   Run: awaiting-human — grant more rounds')
    sink.event({ event: 'card-end', card: '750', status: 'awaiting-human' })
    sink.log('[710]   Merge gate: worktree-setup-command')
    expect(out.screen.map(line => line.replace(/ · \d\d:\d\d$/, ''))).toEqual([
      '⏸ #750 · awaiting-human',
      '    Run: awaiting-human — grant more rounds',
      '⠋ #710',
      '    Merge gate: worktree-setup-command',
    ])
    sink.event({ event: 'card-start', card: '750' })
    sink.event({ event: 'stage', card: '710', stage: 'implement' })
    expect(out.screen.map(line => line.replace(/ · \d\d:\d\d$/, ''))).toEqual([
      '⠋ #750',
      '⠋ #710 · implement',
    ])
  })

  it('re-reads the width on resize', () => {
    const out = new FakeOut(true, 100)
    sink = createConsoleSink({
      out,
      err: out,
      mode: 'live',
      color: false,
      now: () => T0,
      ticker: false,
    })
    sink.event({
      event: 'card-start',
      card: '573',
      title: 'a fairly long title that will need truncating',
    })
    out.columns = 30
    out.emit('resize')
    expect(out.screen[0]!.length).toBeLessThanOrEqual(30)
  })

  it('hides the cursor while live and restores it on finish (Ctrl+C included)', () => {
    const out = new FakeOut(true, 100)
    sink = createConsoleSink({
      out,
      err: out,
      mode: 'live',
      color: false,
      now: () => T0,
      ticker: false,
    })
    sink.event({ event: 'card-start', card: '1' })
    expect(out.text).toContain('\x1b[?25l')
    sink.finish()
    expect(out.text.endsWith('\x1b[?25h')).toBe(true)
  })
})

describe('console sink — other modes (AC3)', () => {
  it('non-TTY: append-only timestamped lines, one per event', () => {
    const out = new FakeOut(false, undefined)
    const sink = createConsoleSink({
      out,
      err: out,
      mode: 'live',
      color: false,
      now: () => Date.parse('2026-10-23T10:00:00Z'),
    })
    sink.event({ event: 'card-start', card: 'ENG-12', title: 'Linear' })
    sink.event({ event: 'stage', card: 'ENG-12', stage: 'review', pr: 4 })
    sink.finish()
    expect(out.text).toBe(
      '2026-10-23T10:00:00.000Z card-start ENG-12 Linear\n2026-10-23T10:00:00.000Z stage ENG-12 review PR #4\n',
    )
  })

  it('a TTY whose width is unknown falls back to line mode', () => {
    const out = new FakeOut(true, undefined)
    const sink = createConsoleSink({ out, err: out, mode: 'live', color: false, now: () => T0 })
    sink.event({ event: 'card-start', card: '1' })
    sink.finish()
    expect(out.text).not.toMatch(ANSI)
    expect(out.text).toMatch(/card-start #1\n$/)
  })

  it('--json: stdout carries only parseable NDJSON events; human text goes to stderr', () => {
    const out = new FakeOut(false, undefined)
    const err = new FakeOut(false, undefined)
    const sink = createConsoleSink({ out, err, mode: 'json', color: false, now: () => T0 })
    sink.log('  banner')
    sink.event({ event: 'card-end', card: '7', status: 'merged', pr: 9 }, 2)
    sink.finish()
    const events = out.text
      .trim()
      .split('\n')
      .map(l => JSON.parse(l))
    expect(events).toEqual([
      {
        ts: new Date(T0).toISOString(),
        iteration: 2,
        event: 'card-end',
        card: '7',
        status: 'merged',
        pr: 9,
      },
    ])
    expect(err.text).toBe('  banner\n')
  })

  it('--quiet: events print nothing, log lines print as today', () => {
    const out = new FakeOut(true, 100)
    const sink = createConsoleSink({ out, err: out, mode: 'quiet', color: false, now: () => T0 })
    sink.event({ event: 'card-start', card: '1' })
    sink.log('  Iteration 1: success — done')
    sink.finish()
    expect(out.text).toBe('  Iteration 1: success — done\n')
  })
})

describe('routeConsoleTo — other output lands above the live rows (AC2: no interleaving)', () => {
  it('routes console.log through the sink only while lines are drawn in place, and restores it', () => {
    const out = new FakeOut(true, 80)
    const sink = createConsoleSink({
      out,
      err: out,
      mode: 'live',
      color: false,
      now: () => T0,
      ticker: false,
    })
    const original = console.log
    const restore = routeConsoleTo(sink)
    sink.event({ event: 'card-start', card: '1', title: 'a' })
    console.log('  [#2] child line %d', 7)
    restore()
    sink.finish()
    expect(console.log).toBe(original)
    expect(strip(out.text)).toContain('  [#2] child line 7\n⠋ #1 · a · 00:00\n')
    const plain = createConsoleSink({
      out: new FakeOut(false, undefined),
      err: out,
      mode: 'live',
      color: false,
    })
    expect(routeConsoleTo(plain)).toBeInstanceOf(Function)
    expect(console.log).toBe(original)
  })
})

describe('a prepared card hands its row to the delivery cycle (one row per card)', () => {
  const platformCases = ['darwin', 'linux']
  it.each(platformCases)('drops the prepare row instead of settling it (platform %s)', platform => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform as NodeJS.Platform)
    const writes: string[] = []
    const out = { isTTY: true, columns: 80, rows: 20, write: (s: string) => (writes.push(s), true) }
    const sink = createConsoleSink({
      out: out as never,
      err: out as never,
      mode: 'live',
      color: false,
      ticker: false,
    })
    sink.event({ event: 'card-start', card: '582' })
    sink.event({ event: 'stage', card: '582', stage: 'prepare', detail: 'planning' })
    sink.event({ event: 'card-end', card: '582', status: 'prepared' })
    sink.finish()
    const after = writes.slice(writes.findIndex(w => w.includes('planning')) + 1).join('')
    expect(after).not.toMatch(/582/)
  })
})

describe('run-renderer-terminal-cards', () => {
  const CLEAR_LINE = '\x1b[2K'

  class FakeTty extends EventEmitter {
    readonly isTTY = true
    chunks: string[] = []
    constructor(
      public columns: number,
      public rows: number,
    ) {
      super()
    }
    write(s: string) {
      this.chunks.push(s)
      return true
    }
    get plain() {
      return this.chunks.join('').replace(ANSI_SEQUENCE, '')
    }
    /** Rows (re)drawn by the most recent write. */
    get lastRedrawRows() {
      return this.chunks.at(-1)!.split(CLEAR_LINE).length - 1
    }
    /** Rows (re)drawn across EVERY write `action` makes — the whole redraw frame, however chunked. */
    rowsDrawnBy(action: () => void) {
      const from = this.chunks.length
      action()
      return this.chunks.slice(from).join('').split(CLEAR_LINE).length - 1
    }
  }

  function sinkOn(out: FakeTty) {
    return createConsoleSink({
      out,
      err: out,
      mode: 'live',
      color: false,
      now: () => 0,
      ticker: false,
    })
  }

  /** Every terminal class the producer recognises, with the icon its final line carries. */
  const TERMINAL = [
    ['merged', '✔'],
    ['awaiting-human', '⏸'],
    ['escalated', '⚠'],
    ['failed', '✖'],
  ] as const

  const occurrences = (text: string, needle: string) => text.split(needle).length - 1

  describe('r0-2 (AC2b): one row per card; past the terminal height the oldest finished cards scroll away', () => {
    it.each(TERMINAL)(
      'W-r0-2a [%s]: after 10 finished cards, a stage event redraws at most rows - 1 rows',
      status => {
        const out = new FakeTty(80, 5)
        const sink = sinkOn(out)
        for (let i = 1; i <= 10; i++) {
          sink.event({ event: 'card-start', card: String(i), title: `t${i}` })
          sink.event({ event: 'card-end', card: String(i), status })
        }
        sink.event({ event: 'card-start', card: '11', title: 't11' })
        sink.event({ event: 'stage', card: '11', stage: 'implement' })
        expect(out.lastRedrawRows).toBeLessThanOrEqual(4)
        expect(out.chunks.at(-1)).toContain('t11')
        sink.finish()
      },
    )

    it.each(TERMINAL)(
      'W-r0-2b [%s]: each finished card ends exactly once — scrolled away above, or on its row in the last frame',
      (status, icon) => {
        const out = new FakeTty(80, 5)
        const sink = sinkOn(out)
        for (let i = 1; i <= 10; i++) {
          sink.event({ event: 'card-start', card: String(i), title: `t${i}` })
          sink.event({ event: 'card-end', card: String(i), status })
        }
        sink.event({ event: 'card-start', card: '11', title: 't11' })
        sink.event({ event: 'stage', card: '11', stage: 'implement' })
        sink.finish()
        const frames = out.chunks.filter(c => c.includes(CLEAR_LINE))
        const last = frames.at(-1)!.replace(ANSI_SEQUENCE, '')
        const above = out.chunks
          .filter(c => !c.includes(CLEAR_LINE))
          .join('')
          .replace(ANSI_SEQUENCE, '')
        for (let i = 1; i <= 10; i++) {
          const line = `${icon} #${i} · t${i} ·`
          expect(occurrences(above, line) + occurrences(last, line)).toBe(1)
        }
      },
    )

    const platformCases = ['darwin', 'linux'] as const
    it.each(platformCases)(
      'W-r0-2e: a re-driven card reuses its own row, never a second one (platform %s)',
      platform => {
        const original = Object.getOwnPropertyDescriptor(process, 'platform')!
        Object.defineProperty(process, 'platform', { value: platform })
        try {
          const out = new FakeTty(80, 10)
          const sink = sinkOn(out)
          sink.event({ event: 'card-start', card: '577', title: 'Linear' })
          sink.event({ event: 'card-end', card: '577', status: 'failed' })
          sink.event({ event: 'card-start', card: '577', title: 'Linear' })
          sink.event({ event: 'stage', card: '577', stage: 'fix 2/10' })
          const last = out.chunks.at(-1)!.replace(ANSI_SEQUENCE, '')
          expect(occurrences(last, '#577 ·')).toBe(1)
          expect(out.chunks.filter(c => !c.includes(CLEAR_LINE)).join('')).not.toContain('#577')
          sink.finish()
        } finally {
          Object.defineProperty(process, 'platform', original)
        }
      },
    )

    it('W-r0-2c: the block never redraws more than rows - 1 rows', () => {
      const out = new FakeTty(80, 5)
      const sink = sinkOn(out)
      for (let i = 1; i <= 8; i++)
        sink.event({ event: 'card-start', card: String(i), title: `t${i}` })
      const rows = out.rowsDrawnBy(() => sink.event({ event: 'stage', card: '8', stage: 'review' }))
      expect(rows).toBeLessThanOrEqual(4)
      sink.finish()
    })

    it('W-r0-2d: after a resize that shrinks the terminal, the cap follows the new rows - 1', () => {
      const out = new FakeTty(80, 10)
      const sink = sinkOn(out)
      for (let i = 1; i <= 8; i++)
        sink.event({ event: 'card-start', card: String(i), title: `t${i}` })
      out.rows = 5
      out.emit('resize')
      const rows = out.rowsDrawnBy(() => sink.event({ event: 'stage', card: '8', stage: 'review' }))
      expect(rows).toBeLessThanOrEqual(4)
      sink.finish()
    })

    it('C-r0-2a: a running card stays live and is redrawn on its stage change', () => {
      const out = new FakeTty(80, 5)
      const sink = sinkOn(out)
      sink.event({ event: 'card-start', card: '1', title: 'a' })
      sink.event({ event: 'card-start', card: '2', title: 'b' })
      sink.event({ event: 'stage', card: '2', stage: 'review' })
      expect(out.chunks.at(-1)!.replace(ANSI_SEQUENCE, '')).toContain('#2 · b · review')
      sink.finish()
    })
  })
})
