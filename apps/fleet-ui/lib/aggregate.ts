import type { Run } from '../app/fleet'

export type GroupBy = 'machine' | 'repo' | 'workflow' | 'state'

export function groupBy(runs: readonly Run[], by: GroupBy) {
  const groups = new Map<string, Run[]>()
  const seen = new Set<string>()
  for (const run of runs) {
    const key = JSON.stringify([run.repo, run.runKey])
    if (seen.has(key)) continue
    seen.add(key)

    const name = run[by === 'machine' ? 'runnerId' : by] ?? ''
    const members = groups.get(name) ?? []
    members.push(run)
    groups.set(name, members)
  }
  return groups
}

export function aggregate(groups: ReadonlyMap<string, Run[]>, selected: readonly string[]) {
  const selection = new Set(selected)
  const totals = { count: 0, done: 0, total: 0, measured: 0, estimated: 0, unknown: 0 }
  for (const [name, runs] of groups) {
    if (selection.size && !selection.has(name)) continue
    totals.count += runs.length
    for (const { progress, tokens = { measured: 0, estimated: 0, unknown: 1 } } of runs) {
      if (progress.total > 0) {
        totals.done += progress.done
        totals.total += progress.total
      }
      totals.measured += tokens.measured
      totals.estimated += tokens.estimated
      totals.unknown += tokens.unknown
    }
  }
  return totals
}
