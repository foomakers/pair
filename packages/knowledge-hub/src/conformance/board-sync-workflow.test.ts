import { spawnSync } from 'child_process'
import { fileSystemService } from '@pair/content-ops'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

// #982 AC1–3. Execute each workflow's shell with only the external node calls stubbed.
const stub = `
node() {
  case "$1" in
    -e) echo true ;;
    */board-event.mjs) echo 'native 982' ;;
    */board-transition.mjs) echo "$RESULT"; return "$EXIT_CODE" ;;
    *) exit 127 ;;
  esac
}
`

describe.each(['../../../..', '../../dataset'])('board sync in %s', root => {
  const path = join(__dirname, root, '.github/workflows/pair-board-sync.yml')
  const workflow = parse(String(fileSystemService.readFileSync(path)))
  const pr = workflow.jobs['pr-state']

  it('starts the PR job on the four pull_request events without a target policy', () => {
    expect(workflow.on).not.toHaveProperty('pull_request_target')
    expect(workflow.on.pull_request.types).toEqual([
      'opened',
      'reopened',
      'ready_for_review',
      'closed',
    ])
    expect(pr.if).toBe("github.event_name == 'pull_request'")
  })

  it('checks out trusted scripts from the default branch', () => {
    const checkout = pr.steps.find((step: { uses?: string }) =>
      step.uses?.startsWith('actions/checkout@'),
    )
    expect(checkout?.with?.ref).toBe('${{ github.event.repository.default_branch }}')
  })

  describe.each(['created', 'pr-state'])('%s', job => {
    const step = workflow.jobs[job].steps.find((s: { run?: string }) => s.run)

    function run(result: object, token: boolean, exitCode = 0) {
      const { status, stdout, stderr } = spawnSync('bash', ['-e', '-c', stub + step.run], {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          RESULT: JSON.stringify(result),
          EXIT_CODE: String(exitCode),
          HAS_PROJECT_TOKEN: String(token),
        },
      })
      return { status, output: stdout + stderr }
    }

    it.each([0, 1])('names the missing secret on failure (transition exit %i)', code => {
      const { status, output } = run({ confirmed: false }, false, code)
      expect(status).toBe(1)
      expect(output).toContain('PAIR_PROJECT_TOKEN')
    })

    it('reports failure without blaming a configured secret', () => {
      const { status, output } = run({ confirmed: false }, true)
      expect(status).toBe(1)
      expect(output).not.toContain('PAIR_PROJECT_TOKEN')
    })

    it('succeeds on a confirmed transition', () => {
      expect(run({ confirmed: true }, true).status).toBe(0)
    })

    it('allows a missing board with a notice even without a token', () => {
      const { status, output } = run({ confirmed: false, skipped: 'board-unconfigured' }, false)
      expect(status).toBe(0)
      expect(output).toMatch(/::notice::.*board-unconfigured/)
    })

    it('derives token presence from the project secret', () => {
      expect(step.env.HAS_PROJECT_TOKEN).toBe("${{ secrets.PAIR_PROJECT_TOKEN != '' }}")
    })
  })
})
