import { fileSystemService as fs } from '@pair/content-ops'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

// #939 AC5/AC6: shipped instructions name the REST call; GraphQL-backed `gh` only where REST has none.
const DATASET = join(__dirname, '../../dataset')
const GUIDE =
  '.pair/knowledge/guidelines/collaboration/project-management-tool/github-implementation.md'
const GRAPHQL_BACKED =
  /\bgh (pr (view|diff|checks|merge|review|create|edit|comment|list|close|ready)|issue (view|create|edit|list|close|comment)|project [a-z][a-z-]*|repo view|api graphql)\b/
// Adopter CI examples and Linear's own API are outside the story;
// github.mjs has its own recorded-argv allowlist (github.test.ts).
const EXCLUDED = [
  /dependency-security\.md$/,
  /secure-development\.md$/,
  /host\/(github|linear)\.mjs$/,
]
// The operations with no REST equivalent, per file.
const ALLOWED: Record<string, RegExp> = {
  [GUIDE]:
    /gh pr ready|gh pr merge \S+ --auto|closingIssuesReferences|addCloseIssueReferences|viewer \{ login \}|linked to the repository/,
  '.skills/capability/publish-pr/SKILL.md': /gh pr ready/,
}

const walk = (dir: string): string[] =>
  fs.readdirSync(dir).flatMap(entry => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? walk(path) : [path]
  })

describe('shipped dataset names REST GitHub calls (#939)', () => {
  it('has no GraphQL-backed gh call outside the allowlist', () => {
    const hits = walk(DATASET)
      .map(path => ({ path, file: relative(DATASET, path) }))
      .filter(({ file }) => !EXCLUDED.some(x => x.test(file)))
      .flatMap(({ path, file }) =>
        fs
          .readFileSync(path)
          .split('\n')
          .flatMap((line, i) =>
            GRAPHQL_BACKED.test(line) && !ALLOWED[file]?.test(line)
              ? [`${file}:${i + 1}: ${GRAPHQL_BACKED.exec(line)?.[0]}`]
              : [],
          ),
      )
    expect(hits).toEqual([])
  })

  it('lists in the GitHub guide every operation that stays GraphQL', () => {
    const guide = fs.readFileSync(join(DATASET, GUIDE))
    const section = guide.split('## Calls that stay GraphQL')[1]?.split('\n## ')[0] ?? ''
    for (const operation of [
      /linked to the repository.*`pm-project`/,
      /viewer \{ login \}/,
      /gh pr ready/,
      /gh pr merge \S+ --auto/,
      /closingIssuesReferences.*addCloseIssueReferences/,
    ])
      expect(section).toMatch(operation)
  })
})
