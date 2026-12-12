import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'

const adoptionPath = '.pair/adoption/tech/capability-bindings.json'
const sources = {
  invocation: 'invocation',
  selected: 'selected map',
  adoption: 'project adoption',
  default: 'KB default',
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

const isText = value => typeof value === 'string' && value.trim().length > 0
const isEvidence = value => isText(value) || (isRecord(value) && Object.keys(value).length > 0)
const isEvidenceList = value => Array.isArray(value) && value.every(isEvidence)
const oneOf =
  (...values) =>
  value =>
    values.includes(value)
const isHead = value => typeof value === 'string' && /^(?:[\da-f]{40}|[\da-f]{64})$/i.test(value)
const isIssueId = value => (Number.isSafeInteger(value) && value > 0) || isText(value)
const isRisk = oneOf('green', 'yellow', 'red')
const listOf = accepts => value => Array.isArray(value) && value.every(accepts)

const isPlacement = value =>
  isRecord(value) &&
  isText(value.name) &&
  ['core', 'supporting', 'generic'].includes(value.classification)

const isRelationship = value =>
  isRecord(value) &&
  isText(value.source) &&
  isText(value.target) &&
  ['balanced', 'unbalanced'].includes(value.verdict) &&
  typeof value.volatile === 'boolean' &&
  isEvidence(value.evidence)

const isSecurityFinding = value =>
  isRecord(value) &&
  isRisk(value.severity) &&
  ['introduced', 'pre-existing'].includes(value.origin) &&
  isText(value.category) &&
  isText(value.location) &&
  isText(value.recommendation)

function isHttpUrl(value) {
  if (!isText(value)) return false
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
  } catch {
    return false
  }
}

function isAssessment(value) {
  if (!isRecord(value)) return false
  if (value.outcome === 'proposed') {
    const { proposal } = value
    return (
      isRecord(proposal) &&
      isText(proposal.content) &&
      isText(proposal.target) &&
      isEvidence(proposal.decisionMetadata)
    )
  }
  return (
    ['unchanged', 'declined', 'unresolved', 'delegated'].includes(value.outcome) &&
    isEvidence(value.evidence)
  )
}

function isCheckpoint(value) {
  if (!isRecord(value)) return false
  if (value.outcome === 'absent') return true
  return (
    ['resumed', 'written'].includes(value.outcome) &&
    isIssueId(value.story) &&
    isText(value.branch) &&
    Array.isArray(value.tasks) &&
    value.tasks.every(task => isRecord(task) && isText(task.id) && isText(task.state))
  )
}

const port = (shape, accepts) => ({ shape, accepts })

function contract(skillId, inputs, outputPorts, verify) {
  return {
    defaultEntryPoint: `pair-capability-${skillId}`,
    skillId,
    version: 1,
    inputs,
    outputs: Object.fromEntries(
      Object.entries(outputPorts).map(([name, { shape }]) => [name, shape]),
    ),
    failure: 'stop',
    validateOutputs(binding, outputs, context) {
      for (const [name, { shape, accepts }] of Object.entries(outputPorts)) {
        if (!accepts(outputs[name])) {
          throw selectionError(
            binding.slot,
            `invalid ${name}`,
            `Return ${name} as ${shape}`,
            binding.entryPoint,
          )
        }
      }
      verify?.(binding, outputs, context)
    },
  }
}

const assessment = (skillId, inputs) =>
  contract(skillId, inputs, {
    assessment: port(
      'proposed with proposal content, target and decisionMetadata, or unchanged, declined, unresolved or delegated with evidence',
      isAssessment,
    ),
  })

const bootstrapAssessment = skillId =>
  assessment(skillId, {
    context: 'project facts and existing adoption relevant to this assessment',
    options: 'existing choice and approval arguments when supplied',
  })

const decision = scope =>
  contract(
    'record-decision',
    {
      decision: 'decision type, topic and confirmed proposal or decision context',
      scope,
    },
    {
      recordPath: port('path to the recorded decision', isText),
      adoption: port('verified adoption update or explicit not-applicable evidence', isEvidence),
    },
  )

const subdomains = (scope, rateVolatility = true) =>
  contract(
    'map-subdomains',
    { scope },
    {
      placements: port(
        rateVolatility
          ? 'list of placements with name, core/supporting/generic classification and high/medium/low volatility'
          : 'list of placements with name and core/supporting/generic classification',
        listOf(
          value =>
            isPlacement(value) &&
            (!rateVolatility || ['high', 'medium', 'low'].includes(value.volatility)),
        ),
      ),
      catalogEvidence: port('evidence accounting for the requested scope', isEvidence),
    },
  )

const contexts = scope =>
  contract(
    'map-contexts',
    { scope },
    {
      contextMap: port('bounded contexts and scoped map evidence', isEvidence),
      relationships: port(
        'list of relationship verdicts with source, target, balanced/unbalanced verdict, volatile flag and evidence',
        listOf(isRelationship),
      ),
    },
  )

const grill = (mode, context) =>
  contract(
    'grill',
    { mode, context },
    {
      synthesis: port('requirements or alignment synthesis with completion status', isEvidence),
      openItems: port('list of outstanding items', isEvidenceList),
    },
  )

const issueWriter = (type, operation) =>
  contract(
    'write-issue',
    {
      type,
      operation,
      content: 'approved content and applicable parent, state and labels',
    },
    {
      id: port('verified issue identifier', isIssueId),
      outcome: port(
        'created, updated or already-exists',
        oneOf('created', 'updated', 'already-exists'),
      ),
    },
  )

const classify = (context, target) =>
  contract(
    'classify',
    { context, target },
    {
      matrix: port('classification matrix with dimension evidence', isEvidence),
      tier: port(
        'risk:green, risk:yellow or risk:red',
        oneOf('risk:green', 'risk:yellow', 'risk:red'),
      ),
    },
  )

const adoptionCheck = scope =>
  contract(
    'verify-adoption',
    { scope },
    {
      findings: port('list of compliance findings', isEvidenceList),
      coverage: port('adoption areas checked and any unavailable adoption', isEvidence),
    },
  )

const gateResults = port(
  'nonempty list of named gate outcomes with pass, fail, pending or skipped status',
  value =>
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      gate =>
        isRecord(gate) &&
        isText(gate.name) &&
        ['pass', 'fail', 'pending', 'skipped'].includes(gate.status),
    ),
)

function requireOutcomes(binding, field, outcomes, required) {
  const { slot, entryPoint } = binding
  if (!Array.isArray(required) || !required.length || !required.every(isText)) {
    throw selectionError(
      slot,
      `missing or invalid required ${field} from the caller`,
      `Resolve the required ${field} independently and supply their names for validation`,
      entryPoint,
    )
  }
  const reported = new Map(outcomes.map(({ name, status }) => [name, status]))
  if (reported.size !== outcomes.length) {
    throw selectionError(
      slot,
      `duplicate ${field} outcomes`,
      `Return one outcome per ${field === 'gates' ? 'gate' : 'check'}`,
      entryPoint,
    )
  }
  const missing = required.filter(name => !reported.has(name) || reported.get(name) === 'skipped')
  if (missing.length) {
    throw selectionError(
      slot,
      `missing required ${field} outcomes: ${missing.join(', ')}`,
      `Return an outcome for each required item that is missing or marked skipped`,
      entryPoint,
    )
  }
}

const contracts = {
  'bootstrap.record-decision': decision('confirmed project, adoption or quality-gate decision'),
  'bootstrap.assess-architecture': bootstrapAssessment('assess-architecture'),
  'bootstrap.assess-stack': bootstrapAssessment('assess-stack'),
  'bootstrap.assess-testing': bootstrapAssessment('assess-testing'),
  'bootstrap.assess-ai': bootstrapAssessment('assess-ai'),
  'bootstrap.assess-infrastructure': bootstrapAssessment('assess-infrastructure'),
  'bootstrap.assess-observability': bootstrapAssessment('assess-observability'),
  'bootstrap.assess-methodology': bootstrapAssessment('assess-methodology'),
  'bootstrap.assess-pm': bootstrapAssessment('assess-pm'),
  'bootstrap.map-subdomains': subdomains('all, with project PRD and available initiatives'),
  'bootstrap.map-contexts': contexts(
    'all, with the subdomain catalog and adopted architecture and stack',
  ),
  'bootstrap.setup-pm': contract(
    'setup-pm',
    {
      context: 'project and existing PM-tool adoption with a confirmed tool when supplied',
    },
    {
      adoption: port('verification of PM-tool configuration and adoption', isEvidence),
    },
  ),
  'bootstrap.setup-harness': contract(
    'setup-harness',
    {
      context: 'project, current harness and accepted configuration request',
    },
    {
      harness: port('name of the configured harness', isText),
      evidence: port('verification of the harness configuration', isEvidence),
    },
  ),
  'brainstorm.grill': grill('interview', 'resolved topic, root context and orientation'),
  'brainstorm.map-subdomains': subdomains('broad discovery capability areas'),
  'brainstorm.map-contexts': contexts('contexts touched by the discovery'),
  'brainstorm.record-decision': decision('approved domain rule change requiring a DDR'),
  'plan-initiatives.write-issue': issueWriter(
    'initiative',
    'create or update the approved initiative',
  ),
  'plan-epics.map-subdomains': subdomains('capability areas in the approved epic breakdown', false),
  'plan-epics.write-issue': issueWriter(
    'epic',
    'create or update the approved epic under its initiative',
  ),
  'plan-stories.write-issue': issueWriter(
    'story',
    'create or update the approved story under its epic',
  ),
  'plan-tasks.map-contexts': contexts('bounded contexts and services touched by the story'),
  'plan-tasks.write-issue': issueWriter(
    'story',
    'update the existing story with its task breakdown',
  ),
  'refine-story.grill': grill(
    'sync',
    'story identifier, current body and prior partial synthesis when present',
  ),
  'refine-story.map-subdomains': subdomains('business capability touched by the story'),
  'refine-story.map-contexts': contexts('contexts and services touched by the story'),
  'refine-story.classify': classify(
    'refinement',
    'story and validated functional and technical analysis',
  ),
  'refine-story.write-issue': issueWriter(
    'story',
    'update the existing story with approved refinement',
  ),
  'implement.checkpoint': contract(
    'checkpoint',
    {
      mode: 'resume or write',
      story: 'story identifier, with progress and TDD handoff options for writes',
    },
    {
      checkpoint: port(
        'absent on resume or resumed or written with story, branch and task states',
        isCheckpoint,
      ),
    },
  ),
  'implement.assess-stack': assessment('assess-stack', {
    context: 'task-scoped dependency proposal or stack non-conformity and adopted stack',
  }),
  'implement.record-decision': decision('new decision or confirmed architectural gap'),
  'implement.verify-adoption': adoptionCheck('adoption domains appropriate to the task'),
  'implement.verify-quality': contract(
    'verify-quality',
    {
      target: 'increment',
      caller: 'implement',
      scope: 'packages touched by the task',
    },
    { gates: gateResults },
  ),
  'implement.tick-task': contract(
    'write-issue',
    {
      id: 'existing story identifier',
      patch: 'diff-checked single checkbox update in write mode with on-failure report',
    },
    {
      outcome: port(
        'ticked, already-ticked, not-found, write-failed or membership-unconfirmed',
        oneOf('ticked', 'already-ticked', 'not-found', 'write-failed', 'membership-unconfirmed'),
      ),
    },
  ),
  'implement.comment-progress': contract(
    'write-issue',
    {
      id: 'existing story identifier',
      comment: 'rendered progress batch in comment mode',
    },
    {
      outcome: port('posted or warned', oneOf('posted', 'warned')),
    },
  ),
  'implement.publish-pr': contract(
    'publish-pr',
    {
      story: 'story identifier',
      handoff: 'verified checkpoint path or inline story handoff',
      boundary: 'published-pr',
      gates: 'publication gate mode; none only when the caller owns the gates',
    },
    {
      pr: port('positive PR number', value => Number.isSafeInteger(value) && value > 0),
      branch: port('published branch name', isText),
      head: port('full pushed commit SHA', isHead),
      url: port('HTTP(S) pull request URL', isHttpUrl),
      gate: port(
        'object with pass or delegated status, full commit head and evidence text',
        value =>
          isRecord(value) &&
          ['pass', 'delegated'].includes(value.status) &&
          isHead(value.head) &&
          isText(value.evidence),
      ),
      board: port(
        'object with confirmed, not-applicable or not-updated status and evidence text',
        value =>
          isRecord(value) &&
          ['confirmed', 'not-applicable', 'not-updated'].includes(value.status) &&
          isText(value.evidence),
      ),
      review: port(
        'object with pending, advisory, not-published or submitted status, dispatch signal and evidence text',
        value =>
          isRecord(value) &&
          ['pending', 'advisory', 'not-published', 'submitted'].includes(value.status) &&
          value.dispatch ===
            (value.status === 'submitted' ? 'already-submitted' : 'review-dispatch-required') &&
          isText(value.evidence),
      ),
    },
    ({ slot, entryPoint }, { gate, head }, context) => {
      if (gate.head.toLowerCase() !== head.toLowerCase()) {
        throw selectionError(
          slot,
          'gate evidence names a different head',
          'Return gate evidence for the published head',
          entryPoint,
        )
      }
      if (gate.status === 'delegated' && context?.gates !== 'none') {
        throw selectionError(
          slot,
          'publication gate was delegated without caller authorization',
          'Run the required publication gates and return the evidence',
          entryPoint,
        )
      }
    },
  ),
  'review.classify': classify(
    'review',
    'current PR diff, reviewed head and story classification floor',
  ),
  'review.verify-quality': contract(
    'verify-quality',
    {
      target: 'review',
      caller: 'review',
      scope: 'all',
      pr: 'PR identifier and current reviewed head',
      requiredGates: 'gate names required by the adopted review target and resolved tier',
    },
    {
      gates: gateResults,
      tree: port(
        'match, ahead, mismatch, unknown, none or no-remote',
        oneOf('match', 'ahead', 'mismatch', 'unknown', 'none', 'no-remote'),
      ),
      head: port('full reviewed commit SHA', isHead),
    },
    (binding, { gates }, context) =>
      requireOutcomes(binding, 'gates', gates, context?.requiredGates),
  ),
  'review.record-decision': decision('missing ADR or approved stack proposal'),
  'review.assess-security': contract(
    'assess-security',
    {
      mode: 'review',
      diff: 'current PR diff at the reviewed head',
    },
    {
      verdict: port(
        'one line with green, yellow or red verdict and reason',
        value => typeof value === 'string' && /^(green|yellow|red) — [^\r\n]+$/i.test(value),
      ),
      findings: port(
        'list of findings with green/yellow/red severity, introduced/pre-existing origin, category, location and recommendation',
        listOf(isSecurityFinding),
      ),
    },
  ),
  'review.assess-cost': contract(
    'assess-cost',
    { diff: 'current PR diff at the reviewed head' },
    {
      verdict: port(
        'cost:green, cost:yellow, cost:orange or cost:red',
        oneOf('cost:green', 'cost:yellow', 'cost:orange', 'cost:red'),
      ),
      signals: port('list of cost signals and their evidence', isEvidenceList),
    },
  ),
  'review.assess-coupling': {
    defaultEntryPoint: 'pair-capability-assess-coupling',
    skillId: 'assess-coupling',
    version: 1,
    inputs: {
      scope: 'literal diff',
      diff: 'current PR diff and access to both ends of touched integrations',
    },
    outputs: {
      verdict: 'one line with balance severity and reason',
      findings: 'collapsed details with evidence for all three dimensions',
    },
    failure: 'stop',
    validateOutputs(binding, outputs, context) {
      validateCouplingOutputs(binding, outputs)
      if (binding.prompts?.result) {
        validateMappedCouplingFindings(binding, outputs.findings, context?.coupling)
      } else if (binding.prompts?.request && outputs.findings.trim()) {
        validateNativeCouplingFindings(binding, outputs.findings, context?.coupling)
      }
    },
  },
  'review.verify-adoption': adoptionCheck('all, against the current PR diff'),
  'review.assess-stack': assessment('assess-stack', {
    context: 'unlisted dependencies from the current PR diff and adopted stack',
  }),
  'review.verify-done': contract(
    'verify-done',
    {
      context: 'current PR, reviewed head and linked story when available',
      requiredChecks: 'applicable Definition of Done criterion names resolved by review',
    },
    {
      checks: port(
        'list of DoD outcomes with name and pass, fail, halt or skipped status; skipped requires a reason',
        listOf(
          check =>
            isRecord(check) &&
            isText(check.name) &&
            (['pass', 'fail', 'halt'].includes(check.status) ||
              (check.status === 'skipped' && isText(check.reason))),
        ),
      ),
    },
    (binding, { checks }, context) =>
      requireOutcomes(binding, 'checks', checks, context?.requiredChecks),
  ),
  'review.analyze-debt': contract(
    'analyze-debt',
    {
      scope: 'all, against the current review context',
    },
    {
      report: port('debt report with assessed scope and evidence', isEvidence),
      findings: port('list of debt items and severities', isEvidenceList),
    },
  ),
  'review.execute-manual-tests': contract(
    'execute-manual-tests',
    {
      scope: 'all',
      priority: 'P0',
      suite: 'existing QA suite and deployed or released artifact under test',
    },
    {
      report: port('manual suite report with execution outcomes', isEvidence),
    },
  ),
}

const isEntryPoint = value =>
  typeof value === 'string' &&
  /^(?:@[A-Za-z0-9][A-Za-z0-9_.-]*\/)?[A-Za-z0-9][A-Za-z0-9_.-]*(?:[:/@][A-Za-z0-9][A-Za-z0-9_.-]*)*$/.test(
    value,
  )

function selectionError(slot, problem, correction, entryPoint) {
  const label =
    typeof slot === 'string' && Object.hasOwn(contracts, slot)
      ? slot
      : (JSON.stringify(slot) ?? '(no slot)')
  const candidate = typeof entryPoint === 'string' ? ` (${JSON.stringify(entryPoint)})` : ''
  return new Error(`${label}${candidate}: ${problem}. ${correction}.`)
}

function contractFor(slot, entryPoint) {
  if (typeof slot !== 'string' || !Object.hasOwn(contracts, slot)) {
    throw selectionError(
      slot,
      'unknown capability slot',
      'Use a slot from the capability inventory',
      entryPoint,
    )
  }
  return contracts[slot]
}

export function providerDeclaration(slot) {
  const { defaultEntryPoint, version, inputs, outputs, failure } = contractFor(slot)
  return {
    entryPoint: defaultEntryPoint,
    slot,
    contractVersions: [version],
    inputs: { ...inputs },
    outputs: { ...outputs },
    failure,
  }
}

function explicitBinding(slot, entryPoint, source) {
  if (!isEntryPoint(entryPoint)) {
    throw selectionError(
      slot,
      `${source} has an invalid entry point`,
      'Specify an installed entry-point identity or clear the override',
      entryPoint,
    )
  }
  return { slot, entryPoint, source }
}

function invalidAdoption(slot, problem) {
  return selectionError(slot, `${adoptionPath} ${problem}`, 'Correct or remove the adoption file')
}

export function selectProvider({ slot, invocation, adoption } = {}) {
  const { defaultEntryPoint } = contractFor(slot, invocation)
  if (invocation !== undefined) return explicitBinding(slot, invocation, sources.invocation)
  if (adoption !== undefined) {
    if (!isRecord(adoption)) throw invalidAdoption(slot, 'must be an object')
    if (Object.hasOwn(adoption, 'bindings')) {
      const { bindings } = adoption
      if (!isRecord(bindings)) {
        throw invalidAdoption(slot, 'must have an object-valued bindings field')
      }
      const unknownSlot = Object.keys(bindings).find(key => !Object.hasOwn(contracts, key))
      if (unknownSlot !== undefined) {
        throw invalidAdoption(slot, `has unknown capability slot ${JSON.stringify(unknownSlot)}`)
      }
      if (Object.hasOwn(bindings, slot)) {
        const selected = bindings[slot]
        return explicitBinding(
          slot,
          isRecord(selected) ? selected.entryPoint : undefined,
          sources.adoption,
        )
      }
    }
  }
  return { slot, entryPoint: defaultEntryPoint, source: sources.default }
}

const reviewSlots = Object.keys(contracts).filter(slot => slot.startsWith('review.'))
const isShippedDefault = map => map?.name === 'default' && map.source === 'shipped'
const promptFiles = { readFileBytesSync: readFileSync, realpathSync, statSync }

function isWithin(root, path) {
  const difference = relative(root, path)
  return difference !== '..' && !difference.startsWith(`..${sep}`) && !isAbsolute(difference)
}

function promptRealpath(fs, path, fail) {
  try {
    return fs.realpathSync(path)
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || !error.code) {
      throw fail('is missing or could not be resolved')
    }
    throw fail(`could not be resolved (${error.code})`)
  }
}

function resolvePromptPath(map, path, fs, fail) {
  if (!isText(path) || path.includes('\0') || !/\.md$/i.test(path)) {
    throw fail('must be a relative Markdown (.md) file reference')
  }
  const directory = dirname(map.file)
  const candidate = resolve(directory, path)
  if (win32.parse(path).root || !isWithin(directory, candidate)) {
    throw fail('resolves outside the map directory')
  }

  const realDirectory = promptRealpath(fs, directory, fail)
  if (map.sourceRoot !== undefined) {
    const source = promptRealpath(fs, map.sourceRoot, fail)
    if (!isWithin(source, realDirectory)) throw fail('resolves outside the selected source')
  }
  const realCandidate = promptRealpath(fs, candidate, fail)
  if (!isWithin(realDirectory, realCandidate)) throw fail('resolves outside the map directory')
  return realCandidate
}

function readPrompt(binding, map, { stage, path }, fs) {
  const fail = problem =>
    selectionError(
      binding.slot,
      `${stage} prompt ${JSON.stringify(path)} ${problem}`,
      'Restore or correct the prompt reference in the selected map',
      binding.entryPoint,
    )
  const realCandidate = resolvePromptPath(map, path, fs, fail)
  let content
  try {
    if (fs.statSync(realCandidate).isFile()) content = fs.readFileBytesSync(realCandidate)
  } catch {
    throw fail('could not be read')
  }
  if (content === undefined) throw fail('is not a regular file')
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content)
  } catch {
    throw fail('must contain UTF-8 text')
  }
  if (!isText(text)) throw fail('is empty')
  return { path, text, revision: `sha256:${createHash('sha256').update(content).digest('hex')}` }
}

function resolveMapPrompts(binding, map, fs) {
  const { requestPrompt, resultPrompt } = map.bindings[binding.slot]
  if (requestPrompt === undefined && resultPrompt === undefined) return undefined
  const prompts = {}
  if (requestPrompt !== undefined) {
    prompts.request = readPrompt(binding, map, { stage: 'request', path: requestPrompt }, fs)
  }
  if (resultPrompt !== undefined) {
    prompts.result = readPrompt(binding, map, { stage: 'result', path: resultPrompt }, fs)
  }
  return prompts
}

function assertReviewMap(map) {
  if (!isRecord(map?.bindings)) {
    throw new Error(
      `Invalid bindings in ${JSON.stringify(map?.file)}. Supply a review bindings object.`,
    )
  }
  for (const slot of Object.keys(map.bindings)) {
    if (!reviewSlots.includes(slot)) {
      throw selectionError(
        slot,
        `unknown review capability slot in ${JSON.stringify(map.file)}`,
        'Use a slot from the review inventory',
      )
    }
  }
}

function assertReviewDefaults(defaults) {
  if (!isShippedDefault(defaults)) {
    throw new Error(
      'Missing shipped default map. Restore the packaged capability-providers/default.yaml.',
    )
  }
  assertReviewMap(defaults)
  for (const slot of reviewSlots) {
    const binding = defaults.bindings[slot]
    const entryPoint = binding?.entryPoint
    const { defaultEntryPoint } = contracts[slot]
    if (
      !Object.hasOwn(defaults.bindings, slot) ||
      !isRecord(binding) ||
      entryPoint !== defaultEntryPoint
    ) {
      throw selectionError(
        slot,
        `invalid shipped default in ${JSON.stringify(defaults.file)}`,
        `Restore the built-in entry point ${defaultEntryPoint}`,
        entryPoint,
      )
    }
  }
}

function resolvedReviewBinding(binding, match, prompts) {
  const installedEntryPoint =
    match === null ? null : (match.installedEntryPoint ?? binding.entryPoint)
  if (installedEntryPoint !== null && !isEntryPoint(installedEntryPoint)) {
    throw selectionError(
      binding.slot,
      'invalid installed entry point',
      'Correct the enabled harness inventory',
      installedEntryPoint,
    )
  }
  if (prompts === undefined) return { ...binding, installedEntryPoint }
  const { inputs, outputs } = match.declaration
  return { ...binding, installedEntryPoint, prompts, native: { inputs, outputs } }
}

export function resolveReviewProviders(
  { selected, defaults, adoption, invocation },
  installedFor,
  projectRoot,
  fs = promptFiles,
) {
  const { name, file } = selected
  try {
    assertReviewDefaults(defaults)
    const usesShippedDefault = isShippedDefault(selected)
    if (usesShippedDefault && selected !== defaults) assertReviewDefaults(selected)
    if (!usesShippedDefault) assertReviewMap(selected)
    const explicit = usesShippedDefault ? {} : selected.bindings
    const bindings = reviewSlots.map(slot => {
      const override = invocation?.[slot]
      const binding =
        override === undefined && Object.hasOwn(explicit, slot)
          ? explicitBinding(slot, explicit[slot]?.entryPoint, sources.selected)
          : selectProvider({ slot, invocation: override, adoption })
      const prompts =
        binding.source === sources.selected ? resolveMapPrompts(binding, selected, fs) : undefined
      const installed = installedFor(binding, providerDeclaration(slot))
      const match = matchingProvider(binding, installed, projectRoot, prompts)
      return resolvedReviewBinding(binding, match, prompts)
    })
    return { name, file, source: selected.source, bindings }
  } catch (cause) {
    throw new Error(
      `Provider map ${JSON.stringify(name)} at ${JSON.stringify(file)}: ${cause.message}`,
      { cause },
    )
  }
}

function isInstalledBuiltInAlias(projectRoot, skillId, entryPoint) {
  if (typeof projectRoot !== 'string' || !projectRoot.trim() || projectRoot.includes('\0')) {
    return false
  }
  try {
    const manifest = JSON.parse(
      readFileSync(join(projectRoot, '.pair/.skill-name-map.json'), 'utf8'),
    )
    return manifest?.version === 1 && manifest.skills?.[skillId] === entryPoint
  } catch {
    return false
  }
}

function incompatibleInputs(inputs, contract) {
  if (!isRecord(inputs)) return 'missing or malformed inputs declaration'
  for (const [name, shape] of Object.entries(contract.inputs)) {
    if (inputs[name] !== shape) return `missing or incompatible input ${name}`
  }
  const extraInput = Object.keys(inputs).find(name => !Object.hasOwn(contract.inputs, name))
  return extraInput === undefined
    ? null
    : `caller cannot supply required input ${JSON.stringify(extraInput)}`
}

function incompatibleOutputs(outputs, contract) {
  if (!isRecord(outputs)) return 'missing or malformed outputs declaration'
  for (const [name, shape] of Object.entries(contract.outputs)) {
    if (outputs[name] !== shape) return `missing or incompatible output ${name}`
  }
  return null
}

function supportsContractVersion(versions, expected) {
  return (
    Array.isArray(versions) &&
    versions.every(version => Number.isInteger(version) && version > 0) &&
    versions.includes(expected)
  )
}

function incompatiblePorts({ inputs, outputs }, contract, prompts) {
  const inputProblem = prompts?.request
    ? incompatibleNativePorts(inputs, 'request', 'inputs')
    : incompatibleInputs(inputs, contract)
  return (
    inputProblem ??
    (prompts?.result
      ? incompatibleNativePorts(outputs, 'result', 'outputs')
      : incompatibleOutputs(outputs, contract))
  )
}

function incompatibleDeclaration(declaration, binding, contract, { projectRoot, prompts }) {
  const { slot, entryPoint } = binding
  if (!isRecord(declaration)) return 'missing or malformed capability-provider.json declaration'
  if (
    declaration.entryPoint !== entryPoint &&
    !(
      declaration.entryPoint === contract.defaultEntryPoint &&
      isInstalledBuiltInAlias(projectRoot, contract.skillId, entryPoint)
    )
  ) {
    return 'declared entry point differs from installed identity'
  }
  if (declaration.slot !== slot) return 'declared slot differs from the requested slot'
  if (!supportsContractVersion(declaration.contractVersions, contract.version)) {
    return `invalid contract versions or unsupported version ${contract.version}`
  }
  return (
    incompatiblePorts(declaration, contract, prompts) ??
    (declaration.failure === contract.failure ? null : 'failure semantics must be stop')
  )
}

function incompatibleNativePorts(ports, stage, boundary) {
  return isRecord(ports) && Object.values(ports).every(isText)
    ? null
    : `${stage} mapping requires a valid native ${boundary} declaration`
}

function assertSelectedBinding(binding, contract) {
  if (
    !isEntryPoint(binding?.entryPoint) ||
    !Object.values(sources).includes(binding.source) ||
    (binding.source === sources.selected && !reviewSlots.includes(binding.slot)) ||
    (binding.source === sources.default && binding.entryPoint !== contract.defaultEntryPoint)
  ) {
    throw selectionError(
      binding?.slot,
      'invalid selected binding',
      'Run select to resolve the binding',
      binding?.entryPoint,
    )
  }
}

function matchingProvider(binding, installed, projectRoot, prompts) {
  const contract = contractFor(binding?.slot, binding?.entryPoint)
  assertSelectedBinding(binding, contract)
  const { slot, entryPoint, source } = binding
  if (!Array.isArray(installed)) {
    throw selectionError(
      slot,
      'invalid installed provider inventory',
      'Supply the enabled harness inventory',
      entryPoint,
    )
  }
  const matches = installed.filter(candidate => candidate?.entryPoint === entryPoint)
  if (matches.length === 0) {
    if (source === sources.default) return null
    throw selectionError(
      slot,
      'selected provider is not installed',
      'Install or enable it, or correct the binding',
      entryPoint,
    )
  }
  if (matches.length > 1) {
    throw selectionError(
      slot,
      'installed provider identity is ambiguous',
      'Disable duplicate entries or choose a unique identity',
      entryPoint,
    )
  }
  const problem = incompatibleDeclaration(matches[0].declaration, binding, contract, {
    projectRoot,
    prompts,
  })
  if (problem) {
    throw selectionError(
      slot,
      problem,
      'Install or adapt a compatible provider, or correct the binding',
      entryPoint,
    )
  }
  return matches[0]
}

export function validateProvider(binding, installed, projectRoot) {
  return matchingProvider(binding, installed, projectRoot) === null ? null : binding
}

function stageError(binding, stage, problem, correction) {
  return selectionError(binding.slot, `${stage} stage: ${problem}`, correction, binding.entryPoint)
}

function projectPorts(values, ports) {
  return Object.fromEntries(
    Object.keys(ports)
      .filter(name => Object.hasOwn(values, name))
      .map(name => [name, values[name]]),
  )
}

function invocationInputs(binding, inputs) {
  const contract = contractFor(binding?.slot, binding?.entryPoint)
  assertSelectedBinding(binding, contract)
  if (!isEntryPoint(binding.installedEntryPoint)) {
    throw stageError(binding, 'request', 'missing installed entry point', 'Run binding preflight')
  }
  if (!isRecord(inputs)) {
    throw stageError(
      binding,
      'request',
      'invalid slot inputs',
      'Supply the slot inputs as an object',
    )
  }
  const scoped = projectPorts(inputs, contract.inputs)
  if (
    binding.slot === 'review.assess-coupling' &&
    (scoped.scope !== 'diff' || typeof scoped.diff !== 'string')
  ) {
    throw stageError(
      binding,
      'request',
      'invalid coupling scope',
      'Use scope "diff" and supply the reviewed PR diff',
    )
  }
  return scoped
}

function specialistAction(binding, inputs, scope) {
  return { stage: 'specialist', entryPoint: binding.installedEntryPoint, inputs, scope }
}

export function startInvocation({ binding, inputs }) {
  const scoped = invocationInputs(binding, inputs)
  const request = binding.prompts?.request
  if (request) return { stage: 'request', prompt: request.text, inputs: scoped }
  return specialistAction(binding, scoped, scoped.scope)
}

function mapRequest(binding, scoped, mapping) {
  const { inputs: nativeInputs } = binding.native
  const hasScope = Object.hasOwn(contracts[binding.slot].inputs, 'scope')
  const unexpected = Object.keys(mapping).find(name => !Object.hasOwn(nativeInputs, name))
  if (unexpected !== undefined) {
    throw stageError(
      binding,
      'request',
      `unknown native input ${JSON.stringify(unexpected)}`,
      'Map only the declared native inputs',
    )
  }
  return Object.fromEntries(
    Object.keys(nativeInputs).map(name => {
      const source = Object.hasOwn(mapping, name) ? mapping[name] : undefined
      if (
        typeof source !== 'string' ||
        !Object.hasOwn(scoped, source) ||
        (hasScope && name === 'scope' && source !== 'scope')
      ) {
        const label = typeof source === 'string' ? JSON.stringify(source) : 'missing source'
        throw stageError(
          binding,
          'request',
          `invalid mapping for ${JSON.stringify(name)} (${label})`,
          'Use an available slot input and preserve the caller scope',
        )
      }
      return [name, scoped[source]]
    }),
  )
}

function successfulStageOutputs(binding, stage, result) {
  if (result?.status === 'failed') {
    const reason = isText(result.reason) ? result.reason.trim() : 'no execution reason was supplied'
    throw stageError(binding, stage, reason, 'Fix the stage failure and rerun the step')
  }
  if (result?.status !== 'ok' || !isRecord(result.outputs)) {
    throw stageError(
      binding,
      stage,
      'invalid stage result',
      'Return an ok result with outputs or a failed result with a reason',
    )
  }
  return result.outputs
}

export function advanceInvocation({ binding, inputs, stage, result, context }) {
  const scoped = invocationInputs(binding, inputs)
  if (
    stage !== 'specialist' &&
    !(['request', 'result'].includes(stage) && binding.prompts?.[stage])
  ) {
    throw stageError(binding, 'invocation', 'unexpected stage', 'Advance only the current action')
  }
  const outputs = successfulStageOutputs(binding, stage, result)
  if (stage === 'request') {
    return specialistAction(binding, mapRequest(binding, scoped, outputs), scoped.scope)
  }
  try {
    if (stage === 'specialist' && binding.prompts?.result) {
      assertRequiredOutputs(binding, outputs, binding.native)
      return {
        stage: 'result',
        prompt: binding.prompts.result.text,
        outputs: projectPorts(outputs, binding.native.outputs),
      }
    }
    validateProviderResult(binding, result, context)
  } catch (cause) {
    throw new Error(`${stage} stage: ${cause.message}`, { cause })
  }
  return completeInvocation(binding, stage, outputs, context)
}

function completeInvocation(binding, stage, outputs, context) {
  const contract = contractFor(binding.slot, binding.entryPoint)
  const { name, source, file } = context?.providerMap ?? {}
  if (!isText(name) || !['project', 'shipped'].includes(source) || !isText(file)) {
    throw stageError(
      binding,
      stage,
      'missing or invalid provider map evidence',
      'Supply the selected provider map name, source and file from preflight',
    )
  }
  const prompts = Object.fromEntries(
    Object.entries(binding.prompts ?? {})
      .filter(([name]) => name === 'request' || name === 'result')
      .map(([name, { path, revision }]) => [name, { path, revision }]),
  )
  return {
    stage: 'complete',
    outputs: projectPorts(outputs, contract.outputs),
    evidence: {
      slot: binding.slot,
      contractVersion: contract.version,
      providerMap: { name, source, file },
      installedSkill: binding.installedEntryPoint,
      prompts,
    },
  }
}

function assertRequiredOutputs(binding, outputs, contract) {
  const { slot, entryPoint } = binding
  if (!isRecord(outputs)) {
    throw selectionError(
      slot,
      'missing or malformed provider outputs',
      `Return an outputs object containing ${Object.keys(contract.outputs).join(', ')}`,
      entryPoint,
    )
  }
  for (const name of Object.keys(contract.outputs)) {
    if (!Object.hasOwn(outputs, name) || outputs[name] === undefined) {
      throw selectionError(
        slot,
        `missing ${name}`,
        `Return the required ${name} output`,
        entryPoint,
      )
    }
  }
}

export function validateProviderResult(binding, result, context) {
  const contract = contractFor(binding?.slot, binding?.entryPoint)
  assertSelectedBinding(binding, contract)
  const { slot, entryPoint } = binding
  if (result?.status === 'failed') {
    const reason = typeof result.reason === 'string' && result.reason.trim()
    throw selectionError(
      slot,
      reason ? `provider failed: ${reason}` : 'provider failed without an execution reason',
      'Fix the provider failure and rerun the step',
      entryPoint,
    )
  }
  if (!isRecord(result) || result.status !== 'ok') {
    throw selectionError(
      slot,
      'invalid provider result status',
      'Return an ok result with outputs or a failed result with a reason',
      entryPoint,
    )
  }
  const { outputs } = result
  assertRequiredOutputs(binding, outputs, contract)
  contract.validateOutputs(binding, outputs, context)
  return outputs
}

const couplingFinding =
  /^- \*\*(?:critical|significant|tolerable)\*\* `([^`\r\n\u2028\u2029]+)` ↔ `([^`\r\n\u2028\u2029]+)` · strength (?:intrusive|functional|model|contract) · distance (?:low|moderate|high) · volatility (?:low|medium|high)(?: \(estimated\))? — \S.*$/i

function validateNativeCouplingFindings(binding, findings, coupling) {
  const traces = coupling?.nativeFindings
  if (
    !Array.isArray(traces) ||
    !traces.every(
      trace => isText(trace?.markdown) && isText(trace.source) && isText(trace.target),
    ) ||
    traces.map(trace => trace.markdown).join('\n') !== findings
  ) {
    throw selectionError(
      binding.slot,
      'unverified native findings in the reviewed diff scope',
      'Return a caller-verified integration trace for each native Markdown finding',
      binding.entryPoint,
    )
  }
  for (const { source, target } of traces) {
    validateCouplingIntegration(binding, source, target, coupling)
  }
}

function validateCouplingIntegration({ slot, entryPoint }, source, target, coupling) {
  const integrations = Array.isArray(coupling?.integrations) ? coupling.integrations : []
  const changedPaths = new Set(Array.isArray(coupling?.changedPaths) ? coupling.changedPaths : [])
  const knownIntegration = integrations.some(
    item =>
      (item?.source === source && item.target === target) ||
      (item?.source === target && item.target === source),
  )
  if (!knownIntegration || !(changedPaths.has(source) || changedPaths.has(target))) {
    throw selectionError(
      slot,
      `finding ${JSON.stringify(source)} ↔ ${JSON.stringify(target)} is outside the reviewed diff scope`,
      'Return findings only for reviewed integrations with a changed endpoint',
      entryPoint,
    )
  }
}

function validateMappedCouplingFindings(binding, findings, coupling) {
  const { slot, entryPoint } = binding
  for (const line of findings
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)) {
    const match = couplingFinding.exec(line)
    if (!match) {
      throw selectionError(
        slot,
        'invalid findings',
        'Return one Markdown line per finding with severity, both paths, strength, distance, volatility and a reason',
        entryPoint,
      )
    }
    const [, source, target] = match
    validateCouplingIntegration(binding, source, target, coupling)
  }
}

function validateCouplingOutputs({ slot, entryPoint }, { verdict, findings }) {
  const match =
    typeof verdict === 'string' &&
    !/[\r\n\u2028\u2029]/.test(verdict) &&
    /^(balanced|tolerable|significant|critical) — \S.*$/i.exec(verdict.trim())
  if (!match) {
    throw selectionError(
      slot,
      'invalid verdict',
      'Return one line with a balance severity and reason',
      entryPoint,
    )
  }

  if (typeof findings !== 'string' || (!findings.trim() && match[1].toLowerCase() !== 'balanced')) {
    throw selectionError(
      slot,
      'invalid findings',
      'Return findings as a Markdown body, empty only for a balanced result',
      entryPoint,
    )
  }
}

function readAdoption(slot, projectRoot) {
  const path = join(projectRoot, adoptionPath)
  let contents
  try {
    if (!lstatSync(path, { throwIfNoEntry: false })) return undefined
    contents = readFileSync(path, 'utf8')
  } catch (error) {
    throw invalidAdoption(slot, `could not be read${error.code ? ` (${error.code})` : ''}`)
  }
  try {
    return JSON.parse(contents)
  } catch {
    throw invalidAdoption(slot, 'must contain valid JSON')
  }
}

function readRequest(slot) {
  try {
    const request = JSON.parse(readFileSync(0, 'utf8'))
    if (isRecord(request)) return request
  } catch {
    // Keep diagnostics independent of the raw input.
  }
  throw selectionError(slot, 'invalid request', 'Supply a JSON object on stdin')
}

export function selectProjectProvider({ slot, projectRoot, invocation }) {
  contractFor(slot, invocation)
  if (typeof projectRoot !== 'string' || !projectRoot.trim() || projectRoot.includes('\0')) {
    throw selectionError(slot, 'invalid projectRoot', 'Supply the project root', invocation)
  }
  return selectProvider({
    slot,
    invocation,
    adoption: invocation === undefined ? readAdoption(slot, projectRoot) : undefined,
  })
}

export function runProviderCli(entryUrl, actions, slot) {
  if (!process.argv[1] || fileURLToPath(entryUrl) !== realpathSync(process.argv[1])) return

  try {
    const action = process.argv[2]
    if (!Object.hasOwn(actions, action)) {
      throw selectionError(
        slot,
        'unknown action',
        `Use ${Object.keys(actions).join(', ')} with JSON on stdin`,
      )
    }
    console.log(JSON.stringify(actions[action](readRequest(slot))))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

runProviderCli(import.meta.url, {
  contract: ({ slot }) => providerDeclaration(slot),
  select: selectProjectProvider,
  validate: ({ binding, installed, projectRoot }) =>
    validateProvider(binding, installed, projectRoot),
  'validate-result': ({ binding, result, context }) =>
    validateProviderResult(binding, result, context),
  'start-invocation': startInvocation,
  'advance-invocation': advanceInvocation,
})
