import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const slot = 'review.assess-coupling'

function findProviderAsset() {
  const { resolve } = createRequire(import.meta.url)
  let directory = new URL('.', import.meta.url)
  while (true) {
    const asset = new URL('.pair/knowledge/assets/capability-provider.mjs', directory)
    try {
      resolve(fileURLToPath(asset))
      return asset.href
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error
    }

    const parent = new URL('..', directory)
    if (parent.href === directory.href) {
      throw new Error(
        `${slot}: missing shared provider asset. Restore the installed Pair knowledge base.`,
      )
    }
    directory = parent
  }
}

const {
  runProviderCli,
  selectProjectProvider,
  selectProvider,
  validateProvider,
  validateProviderResult,
} = await import(findProviderAsset())

export function selectCouplingBinding(args) {
  const { entryPoint, source } = selectProvider({ ...args, slot })
  return { entryPoint, source }
}

export function validateCouplingProvider(binding, installed, projectRoot) {
  return validateProvider({ ...binding, slot }, installed, projectRoot) ? binding : null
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

function renderMappingEvidence({ slot, contractVersion, providerMap, installedSkill, prompts }) {
  return [
    `- **Contract:** \`${slot}\` v${contractVersion}`,
    `- **Map:** \`${providerMap.name}\` (${providerMap.source})`,
    `- **Installed skill:** \`${installedSkill}\``,
    ...Object.entries(prompts).map(([stage, { path, revision }]) => {
      const reference = JSON.stringify(path).slice(1, -1).replaceAll('`', '\\u0060')
      return `- **${stage} prompt:** \`${reference}\` · \`${revision}\``
    }),
  ]
}

export function renderCouplingAssessment(binding, assessment, { context, evidence } = {}) {
  const { verdict, findings } = validateProviderResult(
    { ...binding, slot },
    { status: 'ok', outputs: assessment },
    context,
  )
  const { entryPoint, source } = binding
  if (containsDetailsTag(findings)) {
    throw new Error(
      `${slot} (${JSON.stringify(entryPoint)}): invalid findings. Return findings as a Markdown body without a details wrapper.`,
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
    ...(evidence ? renderMappingEvidence(evidence) : []),
    ...(findings.trim() ? ['', findings] : []),
    '',
    '</details>',
  ].join('\n')
}

runProviderCli(
  import.meta.url,
  {
    select: request => {
      const { entryPoint, source } = selectProjectProvider({ ...request, slot })
      return { entryPoint, source }
    },
    validate: ({ projectRoot, binding, installed }) =>
      validateCouplingProvider(binding, installed, projectRoot),
    render: ({ binding, assessment, context, evidence }) =>
      renderCouplingAssessment(binding, assessment, { context, evidence }),
  },
  slot,
)
