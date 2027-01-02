import { posix, win32 } from 'node:path'
import { expect, it } from 'vitest'
import { assetPath } from './ui'

it.each([
  {
    platform: 'linux',
    path: posix,
    entry: '/pkg/dist/fleet/server/ui.js',
    expected: '/pkg/dist/fleet/server/ui/_next/static/app.js',
  },
  {
    platform: 'win32',
    path: win32,
    entry: 'C:\\pkg\\bundle-cli\\index.js',
    expected: 'C:\\pkg\\bundle-cli\\ui\\_next\\static\\app.js',
  },
])('#887 T-1 resolves packaged Fleet assets on $platform', ({ path, entry, expected }) => {
  expect(assetPath(entry, '_next/static/app.js', path)).toBe(expected)
})
