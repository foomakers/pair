import type { ReactNode } from 'react'
import { notFound } from 'next/navigation'
import { isTranslation, translations } from '@/lib/locale'
import SiteLayout from '../site-layout'

export { metadata } from '../site-layout'
export const dynamicParams = false
export function generateStaticParams() {
  return translations.map(locale => ({ locale }))
}

export default async function Layout({
  children,
  params,
}: {
  children: ReactNode
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params
  if (!isTranslation(locale)) notFound()
  return <SiteLayout locale={locale}>{children}</SiteLayout>
}
