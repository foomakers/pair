import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const adoptionPath = '.pair/adoption/tech/capability-bindings.json'
const sources = { invocation: 'invocation', adoption: 'project adoption', default: 'KB default' }

const contracts = {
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
    validateOutputs: validateCouplingOutputs,
  },
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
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

function incompatiblePorts({ inputs, outputs }, contract) {
  if (!isRecord(inputs)) return 'missing or malformed inputs declaration'
  for (const [name, shape] of Object.entries(contract.inputs)) {
    if (inputs[name] !== shape) return `missing or incompatible input ${name}`
  }
  const extraInput = Object.keys(inputs).find(name => !Object.hasOwn(contract.inputs, name))
  if (extraInput !== undefined)
    return `caller cannot supply required input ${JSON.stringify(extraInput)}`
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

function incompatibleDeclaration(declaration, binding, contract, projectRoot) {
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
    incompatiblePorts(declaration, contract) ??
    (declaration.failure === contract.failure ? null : 'failure semantics must be stop')
  )
}

function assertSelectedBinding(binding, contract) {
  if (
    !isEntryPoint(binding?.entryPoint) ||
    !Object.values(sources).includes(binding.source) ||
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

export function validateProvider(binding, installed, projectRoot) {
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
  const problem = incompatibleDeclaration(matches[0].declaration, binding, contract, projectRoot)
  if (problem) {
    throw selectionError(
      slot,
      problem,
      'Install or adapt a compatible provider, or correct the binding',
      entryPoint,
    )
  }
  return binding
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
    if (!Object.hasOwn(outputs, name)) {
      throw selectionError(
        slot,
        `missing ${name}`,
        `Return the required ${name} output`,
        entryPoint,
      )
    }
  }
}

export function validateProviderResult(binding, result) {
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
  contract.validateOutputs(binding, outputs)
  return outputs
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
  select: selectProjectProvider,
  validate: ({ binding, installed, projectRoot }) =>
    validateProvider(binding, installed, projectRoot),
  'validate-result': ({ binding, result }) => validateProviderResult(binding, result),
})
