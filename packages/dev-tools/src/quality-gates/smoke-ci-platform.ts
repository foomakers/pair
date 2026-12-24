import { posix } from 'path'
import ts from 'typescript'

const preservedNodeTypes = '+/// <reference types="node" preserve="true" />'
const fleetProtocolRoot = 'apps/pair-cli/src/fleet/protocol/'
const platformGlobals = new Set([
  'process',
  'require',
  'module',
  '__dirname',
  '__filename',
  'global',
  'globalThis',
  'Bun',
  'Deno',
  'navigator',
  'window',
  'self',
  'eval',
  'Function',
])
const platformCoverageContract =
  'packages/dev-tools/src/quality-gates/contracts/smoke-ci-platform.test.ts'

type ReadSource = (path: string) => string | undefined

export const onlyPreservesNodeTypes = (diff: string): boolean => {
  const hunk = diff.indexOf('\n@@ ')
  if (hunk === -1 || /^(?:old|new) (?:file )?mode /m.test(diff)) return false
  const changes = diff
    .slice(hunk)
    .split('\n')
    .filter(line => /^[+-]/.test(line))
  return (
    changes.includes(preservedNodeTypes) &&
    changes.every(line => line === '+' || line === preservedNodeTypes)
  )
}

// ADR-045 bounds the exemption. Runtime dependencies must stay in the same pure module tree.
function isPlatformIndependentFleetModule(
  path: string,
  readSource: ReadSource,
  seen = new Set<string>(),
): boolean {
  if (!path.startsWith(fleetProtocolRoot) || !path.endsWith('.ts')) return false
  if (seen.has(path)) return true
  const source = readSource(path)
  if (source === undefined) return false
  seen.add(path)

  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest)
  if (file.referencedFiles.length || file.typeReferenceDirectives.length) return false

  const isConfinedImport = (node: ts.ImportDeclaration | ts.ExportDeclaration): boolean => {
    const specifier = node.moduleSpecifier
    if (specifier === undefined) return true
    if (!ts.isStringLiteral(specifier) || !/^\.\.?\//.test(specifier.text)) return false
    if (specifier.text.includes('\\')) return false
    const target = posix.join(posix.dirname(path), specifier.text)
    if (!target.startsWith(fleetProtocolRoot)) return false
    const typeOnly = ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly : node.isTypeOnly
    const targetModule = posix.extname(target) ? target.replace(/\.js$/, '.ts') : `${target}.ts`
    return typeOnly || isPlatformIndependentFleetModule(targetModule, readSource, seen)
  }
  const usesPlatform = (node: ts.Node): true | undefined => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      return isConfinedImport(node) ? undefined : true
    if (
      (ts.isIdentifier(node) && platformGlobals.has(node.text)) ||
      node.kind === ts.SyntaxKind.ImportKeyword ||
      ts.isImportEqualsDeclaration(node) ||
      ts.isImportTypeNode(node) ||
      ts.isMetaProperty(node)
    )
      return true
    return ts.forEachChild(node, usesPlatform)
  }
  return !usesPlatform(file)
}

export function assertPlatformCoverage(
  changed: string[],
  diffFor: (path: string) => string,
  sourceFor: ReadSource,
  baseSourceFor: ReadSource = () => undefined,
): void {
  const productionPathFixes = changed
    .filter(
      path =>
        (path.startsWith('packages/content-ops/src/') || path.startsWith('apps/pair-cli/src/')) &&
        !path.endsWith('.test.ts') &&
        !path.includes('/test-utils/'),
    )
    .filter(path => {
      const diff = diffFor(path)
      if (onlyPreservesNodeTypes(diff)) return false
      if (!path.startsWith(fleetProtocolRoot)) return true
      const header = diff.split('\n@@ ', 1)[0]!
      if (/^(?:(?:old|new) mode |(?:new|deleted) file mode (?!100\d+$))/m.test(header)) return true
      const added = /^(?:new file mode 100\d+|--- \/dev\/null)$/m.test(header)
      const deleted = /^deleted file mode 100\d+$/m.test(header)
      return (
        (!added && !isPlatformIndependentFleetModule(path, baseSourceFor)) ||
        (!deleted && !isPlatformIndependentFleetModule(path, sourceFor))
      )
    })
  if (productionPathFixes.length === 0) return

  const tests = changed
    .filter(path => path.endsWith('.test.ts') && path !== platformCoverageContract)
    .map(sourceFor)
    .filter(source => source !== undefined)
    .join('\n')
  if (!/platform.*(?:darwin|linux)|(?:darwin|linux).*platform/.test(tests))
    throw new Error(
      `product path fixes need platform-injected tests: ${productionPathFixes.join(', ')}`,
    )
}
