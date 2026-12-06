import { defineConfig, devices } from '@playwright/test'
import e2e from '../../playwright.e2e.config'

const host = '127.0.0.1'
const port = 32383
const url = `http://${host}:${port}`

export default defineConfig({
  ...e2e,
  testDir: '.',
  testMatch: 'hero.scenario.ts',
  use: {
    baseURL: url,
    storageState: { cookies: [], origins: [] },
    colorScheme: 'light',
    contextOptions: { reducedMotion: 'reduce' },
  },
  webServer: {
    command: `pnpm exec next start --hostname ${host} --port ${port}`,
    url,
    timeout: 120_000,
    reuseExistingServer: false,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
  ],
})
