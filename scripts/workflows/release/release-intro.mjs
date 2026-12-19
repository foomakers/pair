import { readFileSync } from 'node:fs'

const version = process.argv[2]?.match(/^[vV]?(\d+)\.(\d+)\.\d+(?:[-+][\w.-]+)?$/)
if (!version) {
  console.error('Expected a release version such as 0.6.0')
  process.exit(1)
}
const tag = process.argv[3] ?? version[0]
if (!/^[vV]?\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(tag) || tag.replace(/^[vV]/, '') !== version[0].replace(/^[vV]/, '')) {
  console.error('Release tag must match the version')
  process.exit(1)
}
const heading = `v${version[1]}.${version[2]}`
const source = readFileSync(new URL('../../../apps/website/content/docs/whats-new.mdx', import.meta.url), 'utf8')
const sections = source.split(/^## /m).slice(1)
const section = sections.find((part) => part.split(/\r?\n/, 1)[0].trim() === heading)
if (!section) {
  console.error(`Missing what's-new heading: ${heading}`)
  process.exit(1)
}
const news = section.slice(section.indexOf('\n') + 1).trim().replace(/\]\(\/docs\//g, '](https://pair.foomakers.com/docs/')
const releaseVersion = version[0].replace(/^[vV]/, '')
const install = releaseVersion.includes('-')
  ? `npm install -g https://github.com/foomakers/pair/releases/download/${tag}/pair-cli-${releaseVersion}.tgz`
  : `npm install -g @foomakers/pair-cli@${releaseVersion}`
process.stdout.write(`## What is pair\n\npair helps teams deliver software with AI-assisted workflows and shared project knowledge.\n\n## What's new\n\n${news}\n\n## Getting started\n\n1. Install the CLI: \`${install}\`.\n2. From your project root, run \`pair-cli install\`.\n3. Open your assistant and run \`/pair-next\`.\n\nSee the [quickstart](https://pair.foomakers.com/docs/getting-started/quickstart).\n`)
