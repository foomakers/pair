import type { FileSystemService } from '@pair/content-ops'
import { connectionFile, hubRequest, saveConnection, type Connection } from '../../fleet/connection'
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
    const { hub, credential: token } = connection
    // Best effort: the save failure is what the user has to see.
    await hubRequest({ hub, method: 'DELETE', path: '/v1/runners/self', token }, []).catch(
      () => undefined,
    )
    throw new Error(`Cannot save the Fleet connection: ${(error as Error).message}`)
  }
}

async function ignoreFleetSettings(fs: FileSystemService): Promise<void> {
  const root = fs.currentWorkingDirectory()
  const usesPair = ['.pair', '.git'].every(name => fs.existsSync(fs.resolve(root, name)))
  if (usesPair) await ensureIgnored(fs, root, '.pair/fleet/')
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
  await ignoreFleetSettings(fs)
  return 0
}
