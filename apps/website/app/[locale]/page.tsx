import { Landing } from '../(landing)/landing'
import { copy } from '../(landing)/copy'
import { homeLanguages, type Translation } from '@/lib/locale'
import type { Metadata } from 'next'

type Props = { params: Promise<{ locale: Translation }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params
  const t = copy[locale]
  const title = `pair: ${t.heroTitle} ${t.heroAccent}`
  const description = `pair ${t.heroIntro} ${t.assistedSupervisedOrAutonomous} ${t.youDecideWhoDrives}`
  const preview = { title, description, images: ['/social-preview.png'] }
  return {
    title,
    description,
    alternates: { canonical: '/' + locale, languages: homeLanguages },
    openGraph: { ...preview, locale, siteName: 'pair', type: 'website' },
    twitter: { ...preview, card: 'summary_large_image' },
  }
}
export default async function Page({ params }: Props) {
  return <Landing locale={(await params).locale} />
}
