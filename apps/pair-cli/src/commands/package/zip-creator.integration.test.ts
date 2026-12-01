import { describe, it, expect } from 'vitest'
import { fileSystemService } from '@pair/content-ops'
import { createPackageZip } from './zip-creator'
import type { ManifestMetadata } from './metadata'
import type { RegistryConfig } from '#registry'
import path from 'path'
import os from 'os'

// Helper to create test registry config
function testRegistry(source: string, targetPath = source): RegistryConfig {
  return {
    source,
    behavior: 'mirror',
    description: 'Test registry',
    include: [],
    flatten: false,
    targets: [{ path: targetPath, mode: 'canonical' }],
  }
}

function testManifest(overrides: Partial<ManifestMetadata> = {}): ManifestMetadata {
  return {
    name: 'test-kb',
    version: '1.0.0',
    description: 'Test KB',
    author: 'Tester',
    tags: [],
    license: 'MIT',
    created_at: '2025-11-30T00:00:00Z',
    registries: [],
    ...overrides,
  }
}

describe('createPackageZip - content checksum', () => {
  it('embeds contentChecksum in manifest.json (integration test)', async () => {
    // Use real filesystem for this integration test
    const testDir = path.join(os.tmpdir(), `test-checksum-${Date.now()}`)
    const projectRoot = path.join(testDir, 'project')
    const outputPath = path.join(testDir, 'test-package.zip')

    try {
      // Setup
      fileSystemService.mkdirSync(path.join(projectRoot, '.pair/knowledge'), { recursive: true })
      fileSystemService.writeFileSync(
        path.join(projectRoot, '.pair/knowledge/file.md'),
        'test content',
      )

      const realFs = fileSystemService

      const registries = [testRegistry('.pair/knowledge', '.pair-knowledge')]
      const manifest = testManifest({ registries: ['knowledge'] })

      await createPackageZip({ projectRoot, registries, manifest, outputPath }, realFs)

      // Verify ZIP was created
      expect(fileSystemService.existsSync(outputPath)).toBe(true)

      // Extract and verify manifest contains contentChecksum
      const AdmZip = (await import('adm-zip')).default
      const zip = new AdmZip(outputPath)
      const manifestEntry = zip.getEntry('manifest.json')
      expect(manifestEntry).toBeDefined()

      const manifestContent = manifestEntry!.getData().toString('utf-8')
      const parsedManifest = JSON.parse(manifestContent)

      expect(parsedManifest.contentChecksum).toBeDefined()
      expect(typeof parsedManifest.contentChecksum).toBe('string')
      expect(parsedManifest.contentChecksum).toMatch(/^[a-f0-9]{64}$/)
    } finally {
      // Cleanup
      if (fileSystemService.existsSync(testDir)) {
        fileSystemService.rmSync(testDir, { recursive: true, force: true })
      }
    }
  })

  it('produces deterministic checksum for same content (integration test)', async () => {
    const testDir = path.join(os.tmpdir(), `test-checksum-det-${Date.now()}`)
    const projectRoot1 = path.join(testDir, 'project1')
    const projectRoot2 = path.join(testDir, 'project2')
    const outputPath1 = path.join(testDir, 'package1.zip')
    const outputPath2 = path.join(testDir, 'package2.zip')

    try {
      // Setup project 1
      fileSystemService.mkdirSync(path.join(projectRoot1, '.pair/knowledge'), { recursive: true })
      fileSystemService.writeFileSync(
        path.join(projectRoot1, '.pair/knowledge/file.md'),
        'deterministic',
      )

      // Setup project 2 with same content
      fileSystemService.mkdirSync(path.join(projectRoot2, '.pair/knowledge'), { recursive: true })
      fileSystemService.writeFileSync(
        path.join(projectRoot2, '.pair/knowledge/file.md'),
        'deterministic',
      )

      const realFs = fileSystemService

      const registries = [testRegistry('.pair/knowledge', '.pair-knowledge')]
      const manifest = testManifest({ registries: ['knowledge'] })

      // Create both packages
      await createPackageZip(
        { projectRoot: projectRoot1, registries, manifest, outputPath: outputPath1 },
        realFs,
      )
      await createPackageZip(
        { projectRoot: projectRoot2, registries, manifest, outputPath: outputPath2 },
        realFs,
      )

      const AdmZip = (await import('adm-zip')).default
      const zip1 = new AdmZip(outputPath1)
      const zip2 = new AdmZip(outputPath2)

      const manifest1 = JSON.parse(zip1.getEntry('manifest.json')!.getData().toString('utf-8'))
      const manifest2 = JSON.parse(zip2.getEntry('manifest.json')!.getData().toString('utf-8'))

      expect(manifest1.contentChecksum).toBe(manifest2.contentChecksum)
    } finally {
      if (fileSystemService.existsSync(testDir)) {
        fileSystemService.rmSync(testDir, { recursive: true, force: true })
      }
    }
  })

  it('produces different checksum when content changes (integration test)', async () => {
    const testDir = path.join(os.tmpdir(), `test-checksum-diff-${Date.now()}`)
    const projectRoot1 = path.join(testDir, 'project1')
    const projectRoot2 = path.join(testDir, 'project2')
    const outputPath1 = path.join(testDir, 'package1.zip')
    const outputPath2 = path.join(testDir, 'package2.zip')

    try {
      // Setup project 1
      fileSystemService.mkdirSync(path.join(projectRoot1, '.pair/knowledge'), { recursive: true })
      fileSystemService.writeFileSync(
        path.join(projectRoot1, '.pair/knowledge/file.md'),
        'original content',
      )

      // Setup project 2 with different content
      fileSystemService.mkdirSync(path.join(projectRoot2, '.pair/knowledge'), { recursive: true })
      fileSystemService.writeFileSync(
        path.join(projectRoot2, '.pair/knowledge/file.md'),
        'modified content',
      )

      const realFs = fileSystemService

      const registries = [testRegistry('.pair/knowledge', '.pair-knowledge')]
      const manifest = testManifest({ registries: ['knowledge'] })

      // Create both packages
      await createPackageZip(
        { projectRoot: projectRoot1, registries, manifest, outputPath: outputPath1 },
        realFs,
      )
      await createPackageZip(
        { projectRoot: projectRoot2, registries, manifest, outputPath: outputPath2 },
        realFs,
      )

      const AdmZip = (await import('adm-zip')).default
      const zip1 = new AdmZip(outputPath1)
      const zip2 = new AdmZip(outputPath2)

      const manifest1 = JSON.parse(zip1.getEntry('manifest.json')!.getData().toString('utf-8'))
      const manifest2 = JSON.parse(zip2.getEntry('manifest.json')!.getData().toString('utf-8'))

      expect(manifest1.contentChecksum).not.toBe(manifest2.contentChecksum)
    } finally {
      if (fileSystemService.existsSync(testDir)) {
        fileSystemService.rmSync(testDir, { recursive: true, force: true })
      }
    }
  })

  it('created package passes verification (smoke test)', async () => {
    const testDir = path.join(os.tmpdir(), `test-smoke-${Date.now()}`)
    const projectRoot = path.join(testDir, 'project')
    const outputPath = path.join(testDir, 'test-package.zip')

    try {
      // Setup
      fileSystemService.mkdirSync(path.join(projectRoot, '.pair/knowledge'), { recursive: true })
      fileSystemService.writeFileSync(
        path.join(projectRoot, '.pair/knowledge/doc.md'),
        'smoke test content',
      )

      const realFs = fileSystemService

      const registries = [testRegistry('.pair/knowledge', '.pair-knowledge')]
      const manifest = testManifest({ name: 'smoke-test-kb', registries: ['knowledge'] })

      // Create package
      await createPackageZip({ projectRoot, registries, manifest, outputPath }, realFs)
      expect(fileSystemService.existsSync(outputPath)).toBe(true)

      // Verify package passes verification
      const { verifyPackage } = await import('../kb-verify/verify-package.js')
      const result = await verifyPackage(outputPath, realFs)

      expect(result.valid).toBe(true)
      expect(result.errors).toEqual([])
    } finally {
      if (fileSystemService.existsSync(testDir)) {
        fileSystemService.rmSync(testDir, { recursive: true, force: true })
      }
    }
  })

  it('checksum calculation matches verification logic (regression test for #76)', async () => {
    // This test reproduces the issue found in lifecycle-kb.sh smoke test:
    // Package creation and verification must use consistent checksum calculation
    const testDir = path.join(os.tmpdir(), `test-checksum-regression-${Date.now()}`)
    const projectRoot = path.join(testDir, 'project')
    const outputPath = path.join(testDir, 'test-package.zip')

    try {
      // Setup - create multiple files in nested structure to test path handling
      fileSystemService.mkdirSync(path.join(projectRoot, '.pair/knowledge/sub'), {
        recursive: true,
      })
      fileSystemService.writeFileSync(path.join(projectRoot, '.pair/knowledge/doc.md'), 'content 1')
      fileSystemService.writeFileSync(
        path.join(projectRoot, '.pair/knowledge/sub/nested.md'),
        'content 2',
      )
      fileSystemService.writeFileSync(
        path.join(projectRoot, '.pair/knowledge/README.md'),
        'content 3',
      )

      const realFs = fileSystemService

      const registries = [testRegistry('.pair/knowledge', '.pair-knowledge')]
      const manifest = testManifest({ name: 'regression-test-kb', registries: ['knowledge'] })

      // Create package (this embeds contentChecksum in manifest)
      await createPackageZip({ projectRoot, registries, manifest, outputPath }, realFs)
      expect(fileSystemService.existsSync(outputPath)).toBe(true)

      // Verify package - this must recalculate checksum and match
      const { verifyPackage } = await import('../kb-verify/verify-package.js')
      const result = await verifyPackage(outputPath, realFs)

      // This should pass - both creation and verification use localeCompare for consistent sorting
      expect(result.valid).toBe(true)
      expect(result.errors).toEqual([])
    } finally {
      if (fileSystemService.existsSync(testDir)) {
        fileSystemService.rmSync(testDir, { recursive: true, force: true })
      }
    }
  })

  it('target-layout package with rewritten links passes verification (round-trip)', async () => {
    const testDir = path.join(os.tmpdir(), `test-target-roundtrip-${Date.now()}`)
    const projectRoot = path.join(testDir, 'project')
    const outputPath = path.join(testDir, 'target-package.zip')

    try {
      // Setup target-layout structure with skills registry
      const skillsTargetDir = path.join(projectRoot, '.claude/skills/pair-test')
      fileSystemService.mkdirSync(skillsTargetDir, { recursive: true })

      // Create .pair structure for link targets to exist
      const adoptionDir = path.join(projectRoot, '.pair/adoption/tech')
      fileSystemService.mkdirSync(adoptionDir, { recursive: true })
      fileSystemService.writeFileSync(path.join(adoptionDir, 'tech-stack.md'), '# Tech Stack')

      // Skill file with target-depth links (3 levels: .claude/skills/pair-test)
      fileSystemService.writeFileSync(
        path.join(skillsTargetDir, 'SKILL.md'),
        [
          '# Test Skill',
          '',
          '[Tech Stack](../../../.pair/adoption/tech/tech-stack.md)',
          '[External](https://example.com)',
          '[Anchor](#overview)',
          '',
        ].join('\n'),
      )

      const realFs = fileSystemService

      const registries: RegistryConfig[] = [
        {
          source: '.skills',
          behavior: 'mirror',
          description: 'Skills',
          include: [],
          flatten: false,
          targets: [{ path: '.claude/skills', mode: 'canonical' }],
        },
      ]
      const manifest = testManifest({
        name: 'target-roundtrip-kb',
        registries: ['.skills'],
      })

      // Package from target layout
      await createPackageZip(
        { projectRoot, registries, manifest, outputPath, layout: 'target' },
        realFs,
      )

      expect(fileSystemService.existsSync(outputPath)).toBe(true)

      // Extract and verify link depth was adjusted
      const AdmZip = (await import('adm-zip')).default
      const zip = new AdmZip(outputPath)
      const skillEntry = zip.getEntry('.skills/pair-test/SKILL.md')
      expect(skillEntry).toBeDefined()

      const skillContent = skillEntry!.getData().toString('utf-8')
      // Source layout depth: .skills/pair-test/ = 2 levels, so links use ../../
      expect(skillContent).toContain('../../.pair/adoption/tech/tech-stack.md')
      expect(skillContent).not.toContain('../../../.pair/adoption/tech/tech-stack.md')
      // External and anchor links preserved
      expect(skillContent).toContain('https://example.com')
      expect(skillContent).toContain('#overview')

      // Verify package passes checksum verification
      const { verifyPackage } = await import('../kb-verify/verify-package.js')
      const result = await verifyPackage(outputPath, realFs)
      expect(result.valid).toBe(true)
      expect(result.errors).toEqual([])
    } finally {
      if (fileSystemService.existsSync(testDir)) {
        fileSystemService.rmSync(testDir, { recursive: true, force: true })
      }
    }
  })

  it('corrupted package fails verification (smoke test)', async () => {
    const testDir = path.join(os.tmpdir(), `test-corrupt-${Date.now()}`)
    const projectRoot = path.join(testDir, 'project')
    const outputPath = path.join(testDir, 'corrupt-package.zip')

    try {
      // Setup and create valid package
      fileSystemService.mkdirSync(path.join(projectRoot, '.pair/knowledge'), { recursive: true })
      fileSystemService.writeFileSync(
        path.join(projectRoot, '.pair/knowledge/doc.md'),
        'original content',
      )

      const realFs = fileSystemService

      const registries = [testRegistry('.pair/knowledge', '.pair-knowledge')]
      const manifest = testManifest({ name: 'corrupt-test-kb', registries: ['knowledge'] })

      await createPackageZip({ projectRoot, registries, manifest, outputPath }, realFs)

      // Corrupt the package by replacing checksum in manifest with invalid value
      const AdmZip = (await import('adm-zip')).default
      const zip = new AdmZip(outputPath)
      const manifestEntry = zip.getEntry('manifest.json')
      const manifestData = JSON.parse(manifestEntry!.getData().toString('utf-8'))
      manifestData.contentChecksum = 'corrupted_invalid_checksum_value'
      zip.updateFile('manifest.json', Buffer.from(JSON.stringify(manifestData, null, 2)))
      zip.writeZip(outputPath)

      // Verify corrupted package fails verification
      const { verifyPackage } = await import('../kb-verify/verify-package.js')
      const result = await verifyPackage(outputPath, realFs)

      expect(result.valid).toBe(false)
      expect(result.errors.length).toBeGreaterThan(0)
      expect(result.errors.join('\n')).toContain('checksum')
    } finally {
      if (fileSystemService.existsSync(testDir)) {
        fileSystemService.rmSync(testDir, { recursive: true, force: true })
      }
    }
  })
})
