import { Documentation } from '@/components/docs-layout'
import SiteLayout from '../site-layout'
import type { ReactNode } from 'react'

export { metadata } from '../site-layout'
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <SiteLayout>
      <Documentation locale='en'>{children}</Documentation>
    </SiteLayout>
  )
}
