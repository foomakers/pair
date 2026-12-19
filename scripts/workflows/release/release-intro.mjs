import { readFileSync } from 'node:fs'

const version = process.argv[2]?.match(/^v?(\d+)\.(\d+)\.\d+(?:[-+][\w.-]+)?$/)
if (!version) {
  console.error('Expected a release version such as 0.6.0')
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
process.stdout.write(`## What is pair\n\npair helps teams deliver software with AI-assisted workflows and shared project knowledge.\n\n## What's new\n\n${news}\n\n## Getting started\n\nInstall pair and follow the [quickstart](https://pair.foomakers.com/docs/getting-started/quickstart).\n`)
