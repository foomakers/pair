import { searchIndex } from '@/lib/search'
import { translations, isTranslation } from '@/lib/locale'
import { notFound } from 'next/navigation'

export const dynamic = 'force-static'
export const dynamicParams = false
export function generateStaticParams() {
  return translations.map(locale => ({ locale }))
}

export async function GET(_request: Request, { params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params
  if (!isTranslation(locale)) notFound()
  return Response.json({ type: 'i18n', data: { [locale]: await searchIndex(locale).export() } })
}
