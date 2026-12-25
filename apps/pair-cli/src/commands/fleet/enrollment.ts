import type { FileSystemService } from '@pair/content-ops'
import {
  connectionFile,
  hubRequest,
  readConnection,
  revokeCredential,
  saveConnection,
  type Connection,
} from '../../fleet/connection'
import { ensureIgnored } from '../working-gitignore'

export async function createEnrollCode(port: number): Promise<number> {
  const hub = `http://127.0.0.1:${port}`
  const { code } = await hubRequest({ hub, method: 'POST', path: '/v1/enroll-codes' }, ['code'])
  console.log(`Code: ${code} (single use, expires in 10 minutes)`)
  console.log(
    `On the machine to connect run: pair-cli fleet connect --hub <hub-url> --code ${code}`,
  )
  return 0
}

async function save(fs: FileSystemService, connection: Connection): Promise<void> {
  try {
    await saveConnection(fs, connection)
  } catch (error) {
    // Best effort: the save failure is what the user has to see.
    await revokeCredential(connection).catch(() => undefined)
    throw new Error(`Cannot save the Fleet connection: ${(error as Error).message}`)
  }
}

export async function ignoreFleetSettings(fs: FileSystemService, root: string): Promise<void> {
  const usesPair = ['.pair', '.git'].every(name => fs.existsSync(fs.resolve(root, name)))
  if (!usesPair) return
  try {
    await ensureIgnored(fs, root, '.pair/fleet/')
  } catch (error) {
    // A warning only: after `connect`, failing would contradict the saved connection.
    console.log(
      `Warning: add \`.pair/fleet/\` to ${fs.resolve(root, '.gitignore')} yourself: ${(error as Error).message}`,
    )
  }
}

export async function connectRunner(
  fs: FileSystemService,
  hub: string,
  code: string,
): Promise<number> {
  const file = connectionFile(fs)
  if (fs.existsSync(file)) {
    throw new Error(`Already connected (${file}). Run \`pair-cli fleet leave\` first`)
  }
  const { runnerId, credential } = await hubRequest(
    { hub, method: 'POST', path: '/v1/enroll', token: code },
    ['runnerId', 'credential'],
  )
  await save(fs, { hub, runnerId, credential })
  console.log(`Connected to ${hub} as ${runnerId}`)
  await ignoreFleetSettings(fs, fs.currentWorkingDirectory())
  return 0
}

/** Why the hub may still accept the credential; `undefined` once it cannot. */
async function unconfirmedRevocation(connection: Connection): Promise<string | undefined> {
  try {
    await revokeCredential(connection)
  } catch (error) {
    const { message, cause } = error as Error
    if (cause !== 'unauthorized')
      return `${message} — revoke runner ${connection.runnerId} on the hub`
  }
  return undefined
}

export async function leaveHub(fs: FileSystemService): Promise<number> {
  const file = connectionFile(fs)
  if (!fs.existsSync(file)) throw new Error(`This machine is not connected (no ${file})`)
  const warning = await readConnection(fs).then(
    unconfirmedRevocation,
    (error: Error) => `${error.message}. Revoke this machine's runner on the hub`,
  )
  await fs.rm(file, { force: true })
  console.log(
    warning
      ? `Disconnected locally, revocation not confirmed: ${warning}`
      : 'Disconnected from the Fleet hub',
  )
  return 0
}
