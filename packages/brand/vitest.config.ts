import { defineConfig, coverageConfigDefaults } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { dirname, resolve } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      $components: resolve(__dirname, 'src/components'),
      $tokens: resolve(__dirname, 'src/tokens'),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    css: { include: [/tokens\.css\?raw$/] },
    setupFiles: ['./vitest.setup.ts'],
    exclude: ['**/*.ct.test.tsx', '**/node_modules/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'html'],
      exclude: [
        ...coverageConfigDefaults.exclude,
        '**/*.ct.test.tsx',
        'playwright*.config.ts',
        'vitest.setup.ts',
      ],
      thresholds: {
        branches: 80,
        functions: 80,
        lines: 80,
        statements: 80,
      },
    },
  },
})
