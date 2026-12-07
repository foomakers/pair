import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const slot = 'review.assess-coupling'
const defaultEntryPoint = 'pair-capability-assess-coupling'
const adoptionPath = '.pair/adoption/tech/capability-bindings.json'
const sources = { invocation: 'invocation', adoption: 'project adoption', default: 'KB default' }

// Review owns this contract even when the built-in provider is absent.
const contract = {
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
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isEntryPoint = value =>
  typeof value === 'string' &&
  /^(?:@[A-Za-z0-9][A-Za-z0-9_.-]*\/)?[A-Za-z0-9][A-Za-z0-9_.-]*(?:[:/@][A-Za-z0-9][A-Za-z0-9_.-]*)*$/.test(
    value,
  )

function selectionError(problem, correction, entryPoint) {
  const candidate = typeof entryPoint === 'string' ? ` (${JSON.stringify(entryPoint)})` : ''
  return new Error(`${slot}${candidate}: ${problem}. ${correction}.`)
}

function explicitBinding(entryPoint, source) {
  if (!isEntryPoint(entryPoint)) {
    throw selectionError(
      `${source} has an invalid entry point`,
      'Specify an installed entry-point identity or clear the override',
      entryPoint,
    )
  }
  return { entryPoint, source }
}

function invalidAdoption(problem) {
  return selectionError(`${adoptionPath} ${problem}`, 'Correct or remove the adoption file')
}

export function selectCouplingBinding({ invocation, adoption } = {}) {
  if (invocation !== undefined) return explicitBinding(invocation, sources.invocation)
  if (adoption !== undefined) {
    if (!isRecord(adoption)) throw invalidAdoption('must be an object')
    if (Object.hasOwn(adoption, 'bindings')) {
      const { bindings } = adoption
      if (!isRecord(bindings)) throw invalidAdoption('must have an object-valued bindings field')
      if (Object.hasOwn(bindings, slot)) {
        const selected = bindings[slot]
        return explicitBinding(
          isRecord(selected) ? selected.entryPoint : undefined,
          sources.adoption,
        )
      }
    }
  }
  return { entryPoint: defaultEntryPoint, source: sources.default }
}

function isInstalledBuiltInAlias(projectRoot, entryPoint) {
  if (typeof projectRoot !== 'string' || !projectRoot.trim() || projectRoot.includes('\0')) {
    return false
  }
  try {
    const manifest = JSON.parse(
      readFileSync(join(projectRoot, '.pair/.skill-name-map.json'), 'utf8'),
    )
    return manifest?.version === 1 && manifest.skills?.['assess-coupling'] === entryPoint
  } catch {
    return false
  }
}

function incompatibleDeclaration(declaration, entryPoint, projectRoot) {
  if (!isRecord(declaration)) return 'missing or malformed capability-provider.json declaration'
  if (
    declaration.entryPoint !== entryPoint &&
    !(
      declaration.entryPoint === defaultEntryPoint &&
      isInstalledBuiltInAlias(projectRoot, entryPoint)
    )
  ) {
    return 'declared entry point differs from installed identity'
  }
  if (declaration.slot !== slot) return 'declared slot differs from the review slot'
  const { contractVersions, inputs, outputs, failure } = declaration
  if (
    !Array.isArray(contractVersions) ||
    !contractVersions.every(version => Number.isInteger(version) && version > 0) ||
    !contractVersions.includes(contract.version)
  ) {
    return `invalid contract versions or unsupported version ${contract.version}`
  }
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
  if (failure !== contract.failure) return 'failure semantics must be stop'
  return null
}

function assertSelectedBinding(binding) {
  if (
    !isEntryPoint(binding?.entryPoint) ||
    !Object.values(sources).includes(binding.source) ||
    (binding.source === sources.default && binding.entryPoint !== defaultEntryPoint)
  ) {
    throw selectionError(
      'invalid selected binding',
      'Run select to resolve the binding',
      binding?.entryPoint,
    )
  }
}

export function validateCouplingProvider(binding, installed, projectRoot) {
  assertSelectedBinding(binding)
  const { entryPoint, source } = binding
  if (!Array.isArray(installed)) {
    throw selectionError(
      'invalid installed provider inventory',
      'Supply the enabled harness inventory',
      entryPoint,
    )
  }
  const matches = installed.filter(candidate => candidate?.entryPoint === entryPoint)
  if (matches.length === 0) {
    if (source === sources.default) return null
    throw selectionError(
      'selected provider is not installed',
      'Install or enable it, or correct the binding',
      entryPoint,
    )
  }
  if (matches.length > 1) {
    throw selectionError(
      'installed provider identity is ambiguous',
      'Disable duplicate entries or choose a unique identity',
      entryPoint,
    )
  }
  const problem = incompatibleDeclaration(matches[0].declaration, entryPoint, projectRoot)
  if (problem) {
    throw selectionError(
      problem,
      'Install or adapt a compatible provider, or correct the binding',
      entryPoint,
    )
  }
  return binding
}

function containsDetailsOutsideSpans(markdown) {
  // Consume unmatched backtick runs whole. An escaped backtick ends before the next run.
  const tokens =
    /\\[\\`<]|(`+)(?!`)(?:(?:(?!\r?\n[ \t]*\r?\n)[\s\S])*?(?<!`)\1(?!`))?|(?<tag><\/?details(?=[\s/>])[^>]*>)/gi
  for (const { groups } of markdown.matchAll(tokens)) {
    if (groups.tag) return true
  }
  return false
}

function containsDetailsTag(markdown) {
  const listIndents = [0]
  let fence
  let indentedCode = false
  let afterBlock = true
  let paragraph = false
  let previousLineEnd = 0
  let start = 0
  for (const { 0: line, index } of markdown.matchAll(/^[^\r\n]+/gm)) {
    if (!line.trim()) continue
    const startsBlock =
      afterBlock || /\r?\n[ \t]*\r?\n/.test(markdown.slice(previousLineEnd, index))
    const continuesParagraph = paragraph && !startsBlock
    afterBlock = false
    paragraph = false
    previousLineEnd = index + line.length
    const leading = /^[ \t]*/.exec(line)[0]
    let indent = 0
    for (const char of leading) indent += char === '\t' ? 4 - (indent % 4) : 1
    if (fence && indent < fence.indent) {
      // Leaving a list item also ends its fence.
      fence = undefined
      start = index
    }
    while (indent < listIndents.at(-1)) listIndents.pop()
    let contentIndent = listIndents.at(-1)
    if (indent > contentIndent + 3) {
      // Indented code can continue across blank lines but cannot interrupt a paragraph.
      if (!fence && (indentedCode || startsBlock)) {
        if (!indentedCode && containsDetailsOutsideSpans(markdown.slice(start, index))) return true
        indentedCode = true
        start = previousLineEnd
      } else if (!fence) {
        paragraph = continuesParagraph
      }
      continue
    }
    indentedCode = false

    let content = line.slice(leading.length)
    if (!fence && /^([*_-])(?:[ \t]*\1){2,}[ \t]*$/.test(content)) {
      afterBlock = true
      continue
    }
    if (!fence) {
      const item = /^([-+*]|\d{1,9}[.)])([ \t]{1,4})(?=\S)/.exec(content)
      if (item) {
        contentIndent = indent + item[1].length
        for (const char of item[2]) contentIndent += char === '\t' ? 4 - (contentIndent % 4) : 1
        listIndents.push(contentIndent)
        content = content.slice(item[0].length)
      }
    }
    const delimiter = /^(`{3,}|~{3,})([^\r\n]*)$/.exec(content)
    if (!delimiter) {
      const setext = continuesParagraph && /^(?:=+|-+)[ \t]*$/.test(content)
      afterBlock = !fence && (setext || /^#{1,6}(?:[ \t]|$)/.test(content))
      paragraph = !fence && !afterBlock
      continue
    }
    const [, marker, info] = delimiter
    if (fence) {
      if (
        marker[0] === fence.marker[0] &&
        marker.length >= fence.marker.length &&
        /^[ \t]*$/.test(info)
      ) {
        fence = undefined
        afterBlock = true
        start = index + line.length
      }
    } else if (marker[0] === '~' || !info.includes('`')) {
      if (containsDetailsOutsideSpans(markdown.slice(start, index))) return true
      fence = { marker, indent: contentIndent }
      start = index
    }
  }
  return containsDetailsOutsideSpans(markdown.slice(start))
}

export function renderCouplingAssessment(binding, assessment) {
  assertSelectedBinding(binding)
  const { entryPoint, source } = binding
  const verdict = assessment?.verdict
  const match =
    typeof verdict === 'string' &&
    !/[\r\n\u2028\u2029]/.test(verdict) &&
    /^(balanced|tolerable|significant|critical) — \S.*$/i.exec(verdict.trim())
  if (!match) {
    throw selectionError(
      'invalid verdict',
      'Return one line with a balance severity and reason',
      entryPoint,
    )
  }

  const findings = assessment?.findings
  if (
    typeof findings !== 'string' ||
    (!findings.trim() && match[1].toLowerCase() !== 'balanced') ||
    containsDetailsTag(findings)
  ) {
    throw selectionError(
      'invalid findings',
      'Return findings as a Markdown body without a details wrapper, empty only for a balanced result',
      entryPoint,
    )
  }

  return [
    '### Architecture (Coupling)',
    '',
    `**Verdict:** ${verdict.trim()}`,
    '',
    '<details>',
    '<summary>Details</summary>',
    '',
    `- **Provider:** \`${entryPoint}\``,
    `- **Source:** ${source}`,
    ...(findings.trim() ? ['', findings] : []),
    '',
    '</details>',
  ].join('\n')
}

function readAdoption(projectRoot) {
  const path = join(projectRoot, adoptionPath)
  let contents
  try {
    if (!lstatSync(path, { throwIfNoEntry: false })) return undefined
    contents = readFileSync(path, 'utf8')
  } catch (error) {
    throw invalidAdoption(`could not be read${error.code ? ` (${error.code})` : ''}`)
  }
  try {
    return JSON.parse(contents)
  } catch {
    throw invalidAdoption('must contain valid JSON')
  }
}

function readRequest() {
  try {
    const request = JSON.parse(readFileSync(0, 'utf8'))
    if (isRecord(request)) return request
  } catch {
    // Keep diagnostics independent of the raw input.
  }
  throw selectionError('invalid request', 'Supply a JSON object on stdin')
}

function main(action) {
  if (action === 'render') {
    const { binding, assessment } = readRequest()
    return renderCouplingAssessment(binding, assessment)
  }
  if (action === 'validate') {
    const { projectRoot, binding, installed } = readRequest()
    return validateCouplingProvider(binding, installed, projectRoot)
  }
  if (action === 'select') {
    const { projectRoot, invocation } = readRequest()
    if (typeof projectRoot !== 'string' || !projectRoot.trim() || projectRoot.includes('\0')) {
      throw selectionError('invalid projectRoot', 'Supply the review project root')
    }
    return selectCouplingBinding({
      invocation,
      adoption: invocation === undefined ? readAdoption(projectRoot) : undefined,
    })
  }
  throw selectionError('unknown action', 'Use select, validate or render with JSON on stdin')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  try {
    console.log(JSON.stringify(main(process.argv[2])))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
