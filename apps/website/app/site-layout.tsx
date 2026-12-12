import { RootProvider } from 'fumadocs-ui/provider'
import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import { HydrationMarker } from '@/components/hydration-marker'
import { PostHogProvider } from '@/components/posthog-provider'
import './global.css'
import { I18nProvider } from 'fumadocs-ui/i18n'
import type { Locale } from '@/lib/locale'
import { docsLabels } from '@/lib/docs-labels'

export const metadata: Metadata = {
  metadataBase: new URL(process.env['NEXT_PUBLIC_SITE_URL'] ?? 'https://pair.foomakers.com'),
  title: 'pair: Code is the easy part.',
  description: 'AI-assisted development toolkit for solo devs, teams, and organizations.',
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/favicon.ico', sizes: 'any' },
    ],
    apple: '/apple-touch-icon.png',
  },
  manifest: '/site.webmanifest',
  openGraph: {
    title: 'pair: Code is the easy part.',
    description: 'AI-assisted development toolkit for solo devs, teams, and organizations.',
    images: [{ url: '/social-preview.png', width: 1280, height: 640 }],
    siteName: 'pair',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'pair: Code is the easy part.',
    description: 'AI-assisted development toolkit for solo devs, teams, and organizations.',
    images: ['/social-preview.png'],
  },
}

export default function SiteLayout({
  children,
  locale = 'en',
}: {
  children: ReactNode
  locale?: Locale
}) {
  return (
    <html lang={locale} suppressHydrationWarning>
      <body>
        <PostHogProvider>
          {locale === 'en' ? (
            <RootProvider search={{ options: { type: 'static' } }}>{children}</RootProvider>
          ) : (
            <I18nProvider locale={locale} translations={docsLabels[locale]}>
              <RootProvider search={{ options: { type: 'static', api: `/api/search/${locale}` } }}>
                {children}
              </RootProvider>
            </I18nProvider>
          )}
          <HydrationMarker />
        </PostHogProvider>
      </body>
    </html>
  )
}
