import type { Config } from 'tailwindcss'
import brandPreset from '@pair/brand/tailwind-preset'

export default {
  content: ['./app/**/*.{ts,tsx}', '../../packages/brand/src/**/*.{ts,tsx}'],
  darkMode: 'class',
  presets: [brandPreset],
} satisfies Config
