import { runSupervisorBridge } from './mcp'

const path = process.env['PAIR_SUPERVISOR_SOCKET']
const capability = process.env['PAIR_SUPERVISOR_CAPABILITY']
if (!path || !capability) throw new Error('Supervisor endpoint configuration missing')
void runSupervisorBridge(path, capability).catch(error => {
  process.stderr.write(`${String(error)}\n`)
  process.exitCode = 1
})
