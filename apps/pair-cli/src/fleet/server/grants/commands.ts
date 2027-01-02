import type { Pool } from 'pg'
import type { Operator } from '../http'
import type { Grant } from './can'
import { loadPolicy } from './store'

interface StoredCommand {
  user: Operator
  repoKey: string
  type: string
}

export function grantFor(type: string): Grant | undefined {
  if (type === 'run.start') return 'launch'
  if (type === 'approval.approve' || type === 'approval.reject') return 'approve'
  if (/^(run|step|question|chat)\.[a-z][a-z0-9-]*$/.test(type)) return 'control'
  return undefined
}

export function commandGrants(
  db: Pool,
  lookup: (id: string) => Promise<StoredCommand | undefined>,
) {
  async function recheck(commandId: string): Promise<boolean> {
    const command = await lookup(commandId)
    if (!command) return false
    const grant = grantFor(command.type)
    if (!grant) return false
    const policy = await loadPolicy(db, command.user)
    return policy.can(command.user, command.repoKey, grant)
  }

  return { recheck }
}
