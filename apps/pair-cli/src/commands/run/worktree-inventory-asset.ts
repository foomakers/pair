import { join } from 'node:path'
import type { FileSystemService } from '@pair/content-ops'

/** The read-only maintenance bridge must be installed with the CLI, not supplied by cwd. */
export function worktreeInventoryAsset(
  fs: Pick<FileSystemService, 'existsSync'>,
  moduleDirectory = __dirname,
  resolveShipped = () =>
    require.resolve('@pair/knowledge-hub/dataset/.skills/capability/workflow/scripts/worktree.mjs'),
): string {
  const packaged = join(moduleDirectory, 'assets/worktree-inventory.mjs')
  const built = join(moduleDirectory, '../../assets/worktree-inventory.mjs')
  return [packaged, built].find(path => fs.existsSync(path)) ?? resolveShipped()
}
