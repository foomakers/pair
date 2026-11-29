const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createServer } = require('node:net')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { fileSystemService } = require('@pair/content-ops')
const { supervisorGateProcess } = require('../dist/commands/run/supervisor-gate-process')

async function verify() {
  const fs = fileSystemService
  const parent = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'pair-supervisor-gate-')))
  const worktree = join(parent, 'worktree')
  const listener = createServer(socket => socket.end())
  try {
    fs.mkdirSync(worktree)
    fs.writeFileSync(join(parent, 'outside.txt'), 'fixture')
    process.env.PAIR_GATE_FIXTURE = 'fixture'
    listener.listen(0, '127.0.0.1')
    await once(listener, 'listening')
    const port = String(listener.address().port)

    const run = supervisorGateProcess(worktree)
    const result = await run(
      'sh',
      [
        '-c',
        [
          'set -eu',
          'test -z "${PAIR_GATE_FIXTURE:-}"',
          'test ! -r ../outside.txt',
        'test -x /bin/bash',
          'printf verified > local.txt',
          'if /bin/bash -c \'exec 3<>"/dev/tcp/127.0.0.1/$1"\' bash "$1" 2>/dev/null; then exit 1; fi',
        ].join('\n'),
        'sh',
        port,
      ],
      worktree,
    )
    assert.equal(result.status, 0, result.error?.message ?? result.stderr)
    assert.equal(fs.readFileSync(join(worktree, 'local.txt')), 'verified')
  } finally {
    listener.close()
    fs.rmSync(parent, { recursive: true, force: true })
  }
}

verify().catch(error => {
  console.error(error)
  process.exitCode = 1
})
