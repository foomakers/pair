import nodePath from 'node:path'
import { fileSystemService } from '@pair/content-ops'
import type { Reply } from './http'

// Source runs use the built export. Both CLI packages place it beside the server.
export function assetPath(entry: string, file: string, path = nodePath): string {
  const root = entry.endsWith('.ts') ? '../../../dist/fleet/server/ui' : 'ui'
  return path.join(path.dirname(entry), root, file)
}

export async function fleetAsset(file: string, contentType: string): Promise<Reply> {
  try {
    const body = await fileSystemService.readFileBytes(assetPath(__filename, file))
    return { status: 200, body, contentType }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 404, body: { error: 'not-found' } }
    }
    throw error
  }
}
