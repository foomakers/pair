import { execFileSync, spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const cli = join(dirname(fileURLToPath(import.meta.resolve('oxlint/package.json'))), 'bin/oxlint')
const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '*.test.*'], { encoding: 'utf8', maxBuffer: 1e8 })
  .split('\n')
  .filter(f => /\.test\.[cm]?[jt]sx?$/.test(f) && !f.includes('/dataset/'))
const r = spawnSync(process.execPath, [cli, '-c', join(here, '../test-naming.json'), ...files], { stdio: 'inherit' })
process.exitCode = r.status ?? 2
