import { homeLanguages } from '../../lib/locale'
import type { Metadata } from 'next'
import { Landing } from './landing'
export const metadata: Metadata = {
  alternates: { canonical: '/', languages: homeLanguages },
  title: 'pair: Code is the easy part.',
  description:
    'pair runs your development process with AI, from PRD to merged PR, in assisted, supervised or autonomous mode. Open source. Works with Claude Code, Codex, pi, opencode, Cursor, Copilot and Windsurf.',
  openGraph: {
    title: 'pair: Code is the easy part.',
    description:
      'pair runs your development process with AI, from PRD to merged PR, in assisted, supervised or autonomous mode.',
    type: 'website',
    images: [{ url: '/social-preview.png', width: 1280, height: 640 }],
    siteName: 'pair',
  },
}

export default function HomePage() {
  return <Landing locale='en' />
}
