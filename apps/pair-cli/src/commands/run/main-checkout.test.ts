import { describe, expect, it } from 'vitest'
import { mainCheckout, mainCheckoutOrCwd, type CheckoutIo } from './main-checkout'

/** Fake git: `answers` maps "<cwd> <args…>" to stdout; anything else fails like git outside a repo. */
const io = (answers: Record<string, string>, repository = false): CheckoutIo => ({
  git: (at, ...args) => {
    const out = answers[`${at} ${args.join(' ')}`]
    if (out === undefined) throw new Error('fatal: not a git repository')
    return out
  },
  realpath: path => path,
  isRepository: () => repository,
})

const COMMON = '--path-format=absolute --git-common-dir'
const GIT_DIR = '--absolute-git-dir'
const TOP = '--show-toplevel'

describe('mainCheckout', () => {
  it('returns the top level when run from the main checkout', () => {
    const fake = io({
      [`/repo rev-parse ${COMMON}`]: '/repo/.git',
      [`/repo rev-parse ${GIT_DIR}`]: '/repo/.git',
      [`/repo rev-parse ${TOP}`]: '/repo',
    })
    expect(mainCheckout('/repo', fake)).toBe('/repo')
  })

  const fromWorktree = {
    [`/wt rev-parse ${COMMON}`]: '/repo/.git',
    [`/wt rev-parse ${GIT_DIR}`]: '/repo/.git/worktrees/wt',
    [`/repo rev-parse ${TOP}`]: '/repo',
    [`/repo rev-parse ${GIT_DIR}`]: '/repo/.git',
  }

  it('resolves the main checkout from a worktree through the common git dir', () => {
    expect(mainCheckout('/wt', io(fromWorktree))).toBe('/repo')
  })

  it('prefers the declared pair.mainCheckout', () => {
    const fake = io({
      ...fromWorktree,
      '/wt config --path --get pair.mainCheckout': '/main',
      [`/main rev-parse ${TOP}`]: '/main',
      [`/main rev-parse ${GIT_DIR}`]: '/repo/.git',
    })
    expect(mainCheckout('/wt', fake)).toBe('/main')
  })

  it('rejects a declared checkout that is not the main repository', () => {
    const fake = io({ ...fromWorktree, '/wt config --path --get pair.mainCheckout': '/elsewhere' })
    expect(() => mainCheckout('/wt', fake)).toThrow(/main-checkout-unresolved/)
  })
})

describe('mainCheckoutOrCwd', () => {
  it('falls back to cwd when it is not a git repository', () => {
    expect(mainCheckoutOrCwd('/not-a-repo', io({}))).toBe('/not-a-repo')
  })

  it('surfaces the failure when cwd is a repository whose main checkout cannot be resolved', () => {
    expect(() => mainCheckoutOrCwd('/broken', io({}, true))).toThrow(/main-checkout-unresolved/)
  })
})
