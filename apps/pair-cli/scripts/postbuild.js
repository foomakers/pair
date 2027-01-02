#!/usr/bin/env node
/**
 * Post-build script: Fix package.json imports for compiled output
 *
 * Problem: package.json imports point to src/*.ts files, but runtime needs dist/*.js
 * Solution: Copy package.json to dist/ with imports rewritten for .js files
 */

const fs = require('fs')
const path = require('path')

const rootDir = path.join(__dirname, '..')
const pkgPath = path.join(rootDir, 'package.json')
const distPkgPath = path.join(rootDir, 'dist', 'package.json')

// Read original package.json
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))

// Rewrite imports: ./src/**/*.ts → ./**/*.js
if (pkg.imports) {
  const rewrittenImports = {}
  for (const [key, value] of Object.entries(pkg.imports)) {
    if (typeof value === 'string') {
      // ./src/config/*.ts → ./config/*.js
      // ./src/diagnostics.ts → ./diagnostics.js
      rewrittenImports[key] = value.replace(/^\.\/src\//, './').replace(/\.ts$/, '.js')
    } else {
      rewrittenImports[key] = value
    }
  }
  pkg.imports = rewrittenImports
}

// Remove unnecessary fields for dist
delete pkg.scripts
delete pkg.devDependencies

// Write to dist/package.json
fs.writeFileSync(distPkgPath, JSON.stringify(pkg, null, 2) + '\n')

const stateSource = path.join(
  rootDir,
  '../../packages/knowledge-hub/dataset/.skills/next/control-state.mjs',
)
const stateTarget = path.join(rootDir, 'dist/assets/control-state.mjs')
fs.mkdirSync(path.dirname(stateTarget), { recursive: true })
fs.copyFileSync(stateSource, stateTarget)

// A read-only maintenance command must not execute project-supplied skill code.
fs.copyFileSync(
  path.join(
    rootDir,
    '../../packages/knowledge-hub/dataset/.skills/capability/workflow/scripts/worktree.mjs',
  ),
  path.join(rootDir, 'dist/assets/worktree-inventory.mjs'),
)

const providerSource = path.join(rootDir, '../../packages/knowledge-hub/dataset/.pair')
const providerTarget = path.join(rootDir, 'dist/assets/capability-providers')
fs.cpSync(path.join(providerSource, 'adoption/tech/capability-providers'), providerTarget, {
  recursive: true,
})
fs.copyFileSync(
  path.join(providerSource, 'knowledge/assets/capability-provider.mjs'),
  path.join(providerTarget, 'capability-provider.mjs'),
)
fs.cpSync(
  path.join(providerSource, 'adoption/tech/factories'),
  path.join(rootDir, 'dist/assets/factories'),
  { recursive: true },
)

fs.cpSync(
  path.join(rootDir, 'src/fleet/server/migrations'),
  path.join(rootDir, 'dist/fleet/server/migrations'),
  { recursive: true },
)

const fleetExport = process.argv[2]
if (fleetExport) {
  const ui = path.join(rootDir, 'dist/fleet/server/ui')
  fs.rmSync(ui, { recursive: true, force: true })
  fs.cpSync(path.join(rootDir, fleetExport), ui, { recursive: true })
}

console.log('✅ Post-build: package.json copied to dist/ with rewritten imports')
