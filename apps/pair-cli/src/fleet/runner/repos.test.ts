import { beforeEach, describe, expect, it } from 'vitest'
import { InMemoryFileSystemService } from '@pair/content-ops'
import { connectionFile } from '../connection'
import { readRepos, trackRepo } from './repos'

// #884 AC6: `--repo <path>` follows a git repository as `owner/name`, or fails without a remote.
describe('trackRepo', () => {
  let fs: InMemoryFileSystemService
  beforeEach(() => void (fs = new InMemoryFileSystemService({}, '/work', '/work')))

  /** Answers like `git -C <path> <args>`; undefined stands for a git failure. */
  const git = (origin: string | undefined, root: string | undefined = '/work/pair') => {
    return (_path: string, ...args: string[]) => (args[0] === 'rev-parse' ? root : origin)
  }
  const stored = () => fs.readFileSync(fs.resolve(connectionFile(fs), '../repos.json'))

  it.each([
    'git@github.com:foomakers/pair.git',
    'ssh://git@github.com:22/foomakers/pair.git',
    'https://github.com/foomakers/pair',
    'https://github.com/foomakers/pair.git/',
    'https://user:s3cret@github.com/foomakers/pair.git',
  ])('stores the root of a repository cloned from %s as foomakers/pair', async origin => {
    const tracked = [{ repo: 'foomakers/pair', path: '/work/pair' }]
    expect(await trackRepo(fs, '/work/pair/apps', { git: git(origin) })).toEqual(tracked)
    expect(readRepos(fs)).toEqual(tracked)
    expect(stored()).not.toContain('s3cret')
  })

  it.each([
    { name: 'a directory outside git', answers: () => undefined, message: /not a git repository/ },
    { name: 'no origin remote', answers: git(undefined), message: /no `origin` remote/ },
    { name: 'a local path remote', answers: git('/srv/git/pair.git'), message: /owner\/name/ },
    {
      name: 'a remote with nested groups',
      answers: git('https://user:s3cret@gitlab.com/group/sub/pair.git'),
      message: /owner\/name/,
    },
  ])(
    'refuses $name without showing credentials or losing the list',
    async ({ answers, message }) => {
      await trackRepo(fs, '/work/pair', { git: git('git@github.com:foomakers/pair.git') })
      const before = stored()
      const failure = await trackRepo(fs, '/work/other', { git: answers }).catch(
        (error: Error) => error,
      )
      expect(failure).toMatchObject({ message: expect.stringMatching(message) })
      expect(String(failure)).toContain('/work/other')
      expect(String(failure)).not.toContain('s3cret')
      expect(stored()).toBe(before)
    },
  )

  it('adds other repositories and replaces the entry of a path already followed', async () => {
    await trackRepo(fs, '/work/pair', { git: git('git@github.com:foomakers/pair.git') })
    await trackRepo(fs, '/work/kb', { git: git('git@github.com:foomakers/kb.git', '/work/kb') })
    await trackRepo(fs, '/work/pair', { git: git('git@github.com:fork/pair.git') })
    expect(readRepos(fs)).toEqual([
      { repo: 'foomakers/kb', path: '/work/kb' },
      { repo: 'fork/pair', path: '/work/pair' },
    ])
  })
})
