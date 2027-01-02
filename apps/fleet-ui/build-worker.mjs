import { readFileSync, writeFileSync } from 'node:fs'

const html = readFileSync('out/index.html', 'utf8')
const build = readFileSync('.next/BUILD_ID', 'utf8').trim()
const assets = new Set(['/'])
for (const [, path] of html.matchAll(
  /(?:href|src)="(\/_next\/static\/[\w/-]*[a-f0-9]{16}\.(?:js|css))"/g,
)) {
  assets.add(path)
}

const manifest = JSON.stringify({ build, assets: [...assets] })
const worker = readFileSync('fleet-sw.js', 'utf8')
writeFileSync('out/fleet-sw.js', `self.fleet = ${manifest}\n${worker}`)
