export const meta = {
  name: 'pair-workflow-run',
  description:
    'Run any pair workflow file on one or more cards inside the Workflow tool. Generic: a Bash-capable relay agent runs the shared workflow script (start, next, record, stop), one agent runs each ready step with the composed message unchanged, and the script owns every rule. args: {"workflow":"<name>","cards":["42"],"parallel":2,"config":"mine","policyText":"<verbatim .pair/adoption/tech/automation.md, optional>"}. `card` is accepted for one card. Omitted `parallel` resolves from `## Max Parallelism` in policyText, else 1.',
  phases: [{ title: 'Run' }],
}

// Generic wrapper (#706, ADR-031): no step id, kind, workflow name or routing rule lives here.
// Order, resume, result validity, `when`, loops, includes and host-run steps belong to the script.
const SCRIPT = 'node .claude/skills/pair-capability-workflow/scripts/workflow.mjs'
const HOST = 'claude-workflow'
const ENGINE = 'claude'
const KNOWN_MODELS = ['fable', 'haiku', 'sonnet', 'opus']
const KNOWN_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const isCard = v => typeof v === 'string' && /^[0-9]+$/.test(v)
const isName = v => typeof v === 'string' && /^[a-z][a-z0-9-]*$/.test(v)
const isToken = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v)

function parseArgs(raw) {
  const a = raw ?? {}
  if (!isName(a.workflow)) throw new Error('args.workflow must match ^[a-z][a-z0-9-]*$')
  const cards = a.cards ?? (a.card === undefined ? undefined : [a.card])
  if (!Array.isArray(cards) || cards.length === 0 || !cards.every(isCard))
    throw new Error('args.cards must be a non-empty list of ids matching ^[0-9]+$')
  if (a.config !== undefined && !isToken(a.config))
    throw new Error('args.config is not a safe name')
  if (a.parallel !== undefined && !(Number.isInteger(a.parallel) && a.parallel >= 1))
    throw new Error('args.parallel must be an integer >= 1')
  if (a.policyText !== undefined && typeof a.policyText !== 'string')
    throw new Error('args.policyText must be a string')
  return {
    workflow: a.workflow,
    cards: [...new Set(cards)],
    config: a.config,
    parallel: a.parallel,
    policyText: a.policyText,
  }
}

// ponytail: global ceiling only — the per-tier override lines of `## Max Parallelism` are pair-cli's.
function policyParallelism(text) {
  const lines = (text ?? '').split('\n')
  const at = lines.findIndex(l => /^##\s+Max Parallelism\s*$/.test(l))
  if (at < 0) return 1
  const first = lines.slice(at + 1).find(l => l.trim() !== '' && !l.trim().startsWith('<!--')) ?? ''
  const n = Number(first.trim().replace(/^[-*]\s*/, ''))
  return Number.isInteger(n) && n >= 1 ? n : 1
}

const PARSED = parseArgs(args)
const CAP = PARSED.parallel ?? policyParallelism(PARSED.policyText)

async function pool(thunks, cap) {
  const out = new Array(thunks.length)
  let next = 0
  const worker = async () => {
    for (; next < thunks.length; ) {
      const i = next++
      out[i] = await thunks[i]().catch(() => null)
    }
  }
  await Promise.all(Array.from({ length: Math.min(cap, thunks.length) }, worker))
  return out
}

const RELAY_SCHEMA = {
  type: 'object',
  properties: { exit: { type: 'integer' }, stdout: { type: 'string' }, stderr: { type: 'string' } },
  required: ['exit', 'stdout', 'stderr'],
}

function relayPrompt(command, stdin) {
  const lines = [
    'Run exactly this one shell command from the project root, with no other command and no change to it:',
    command,
  ]
  if (stdin !== undefined) {
    let nonce = 'PAIR_RESULT_EOF'
    for (let i = 0; stdin.includes(nonce); i++) nonce = `PAIR_RESULT_EOF_${i}`
    lines[1] = `${command} <<'${nonce}'\n${stdin}\n${nonce}`
    lines.push('The text between the heredoc markers is stdin; pass it byte for byte.')
  }
  lines.push(
    'Return the exit code, the full stdout and the full stderr exactly as printed. Do not interpret, summarize or fix anything.',
  )
  return lines.join('\n')
}

// One relay agent = one script command. null, a bad shape or unparsable JSON → one retry, then null.
async function relay(label, cmd, stdin) {
  const prompt = relayPrompt(`${SCRIPT} ${cmd}`, stdin)
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await agent(prompt, {
      label,
      model: 'haiku',
      effort: 'low',
      schema: RELAY_SCHEMA,
      phase: 'Run',
    }).catch(() => null)
    if (!reply || typeof reply.exit !== 'number' || typeof reply.stdout !== 'string') continue
    if (reply.exit !== 0) return { error: String(reply.stderr || reply.stdout).trim() }
    try {
      const json = JSON.parse(reply.stdout)
      if (json !== null && typeof json === 'object') return { json }
    } catch {}
  }
  return null
}

const resumeCommand = (card, runId) =>
  `pair-cli run ${PARSED.workflow} --card ${card}${runId ? ` --run-id ${runId}` : ''}`

async function runCard(card) {
  const tag = `#${card}`
  const out = { card, state: 'failed', reason: undefined, resume: undefined, notes: [] }
  const stopWith = (state, reason, runId) => {
    Object.assign(out, { state, reason })
    if (state !== 'done') out.resume = resumeCommand(card, runId)
    return out
  }
  const opened = await relay(
    `${tag} start`,
    `start ${PARSED.workflow} --card ${card} --engine ${ENGINE} --host ${HOST}${PARSED.config ? ` --config ${PARSED.config}` : ''}`,
  )
  if (!opened) return stopWith('failed', 'relay-failed')
  if (opened.error) return stopWith('failed', opened.error)
  const { runId, lease, status } = opened.json
  if (!isToken(runId)) return stopWith('failed', 'relay-failed: no run id')
  const release = async () => {
    if (isToken(lease)) await relay(`${tag} stop`, `stop ${runId} --lease ${lease}`)
  }
  const end = async (state, reason) => {
    await release()
    return stopWith(state, reason, runId)
  }
  if (status === 'complete') return end('done')
  if (status === 'failed' || status === 'parked')
    return end(status, (opened.json.warnings ?? []).join('; ') || status)
  if (!isToken(lease)) return stopWith('failed', 'relay-failed: no lease', runId)

  const why = (j, fallback) => {
    const ev = (j.events ?? [])
      .filter(e => e.state === 'failed' || e.state === 'blocked')
      .map(e => `${e.step}: ${e.reason ?? e.summary ?? e.state}`)
      .join('; ')
    return j.held?.summary ?? j.blocked?.detail ?? (ev || fallback)
  }

  for (;;) {
    const nx = await relay(`${tag} next`, `next ${runId} --lease ${lease}`)
    if (!nx) return stopWith('failed', 'relay-failed', runId)
    if (nx.error) return end('failed', nx.error)
    const { run, ready = [], approval } = nx.json
    if (approval)
      return end(
        'parked',
        `needs-human: approval pending — resume in a session or with ${resumeCommand(card, runId)}`,
      )
    if (run === 'done') return end('done')
    if (run === 'failed' || run === 'parked') return end(run, why(nx.json, run))
    const human = ready.find(s => s.interactive === true)
    if (human)
      return end(
        'parked',
        `needs-human: ${human.id} is interactive — resume in a session or with ${resumeCommand(card, runId)}`,
      )
    const other = ready.find(s => (s.settings?.engine ?? ENGINE) !== ENGINE)
    if (other)
      return end(
        'parked',
        `engine ${other.settings.engine} needed by ${other.id}: run ${resumeCommand(card, runId)}`,
      )

    const results = await parallel(
      ready.map(step => async () => {
        const { model, effort } = step.settings ?? {}
        const usable = KNOWN_MODELS.includes(model)
        const opts = { label: `${tag} ${step.id}`, phase: 'Run' }
        if (usable) opts.model = model
        if (KNOWN_EFFORTS.includes(effort)) opts.effort = effort
        if (model !== undefined && !usable) {
          const note = `${step.id}: model ${model} cannot be set by the Workflow tool; ran on the session model`
          out.notes.push(note)
          log(`${tag} ${note}`)
        }
        const final = await agent(step.message, opts).catch(() => null)
        return {
          step,
          final: typeof final === 'string' ? final : final == null ? '' : JSON.stringify(final),
          usable,
        }
      }),
    )
    for (const r of results) {
      const { step, final, usable } = r
      // Usage is never passed: the script estimates it when telemetry is on and no count is reported.
      const flags = `--attempt ${step.attempt}${usable && step.settings?.model ? ` --model ${step.settings.model}` : ''}`
      if (!isToken(step.id)) return end('failed', 'relay-failed: unsafe step id')
      const rec = await relay(
        `${tag} record ${step.id}`,
        `record ${runId} ${step.id} --lease ${lease} ${flags} --result -`,
        final,
      )
      if (!rec)
        return stopWith(
          'failed',
          `relay-failed: ${step.id} stays running; the next host re-runs it`,
          runId,
        )
      if (rec.error) return end('failed', rec.error)
    }
  }
}

log(
  `pair-workflow-run: ${PARSED.workflow} on ${PARSED.cards.map(c => `#${c}`).join(' ')} (parallel ${CAP})`,
)
const cardResults = await pool(
  PARSED.cards.map(card => () => runCard(card)),
  CAP,
)
const summary = cardResults.map(
  (r, i) => r ?? { card: PARSED.cards[i], state: 'failed', reason: 'wrapper-error' },
)
return {
  workflow: PARSED.workflow,
  cards: summary.map(r => ({ ...r, ...(r.notes?.length ? {} : { notes: undefined }) })),
}
