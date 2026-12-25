import { describe, expect, it, vi } from 'vitest'
import { worktreeInventoryAsset } from './worktree-inventory-asset'

describe('trusted worktree inventory bridge', () => {
  it.each([
    { platform: 'darwin', root: '/private/tmp/Pair CLI' },
    { platform: 'linux', root: '/usr/local/lib/pair-cli' },
  ])('resolves only the installed asset on platform $platform', ({ root }) => {
    const asset = `${root}/dist/assets/worktree-inventory.mjs`
    const existsSync = vi.fn((path: string) => path === asset)
    const shipped = vi.fn(() => `${root}/node_modules/@pair/knowledge-hub/dataset/worktree.mjs`)
    expect(worktreeInventoryAsset({ existsSync }, `${root}/dist/commands/run`, shipped)).toBe(asset)
    expect(existsSync).toHaveBeenCalledWith(asset)
    expect(shipped).not.toHaveBeenCalled()
    const packaged = `${root}/bundle-cli/assets/worktree-inventory.mjs`
    expect(
      worktreeInventoryAsset(
        { existsSync: path => path === packaged },
        `${root}/bundle-cli`,
        shipped,
      ),
    ).toBe(packaged)
    expect(shipped).not.toHaveBeenCalled()
    expect(
      worktreeInventoryAsset({ existsSync: () => false }, `${root}/src/commands/run`, shipped),
    ).toBe(shipped())
  })
})
