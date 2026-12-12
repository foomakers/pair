import { Documentation } from '@/components/docs-layout'
import type { Translation } from '@/lib/locale'
import type { ReactNode } from 'react'

export default async function Layout({
  children,
  params,
}: {
  children: ReactNode
  params: Promise<{ locale: Translation }>
}) {
  return <Documentation locale={(await params).locale}>{children}</Documentation>
}
