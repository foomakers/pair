import { fileSystemService } from '@pair/content-ops/file-system'

const html = fileSystemService.readFileSync('out/index.html')
const build = fileSystemService.readFileSync('.next/BUILD_ID').trim()
const assets = new Set(['/'])
for (const [, path] of html.matchAll(
  /(?:href|src)="(\/_next\/static\/[\w/-]*[a-f0-9]{16}\.(?:js|css))"/g,
)) {
  assets.add(path)
}

const manifest = JSON.stringify({ build, assets: [...assets] })
const worker = fileSystemService.readFileSync('fleet-sw.js')
fileSystemService.writeFileSync('out/fleet-sw.js', `self.fleet = ${manifest}\n${worker}`)
