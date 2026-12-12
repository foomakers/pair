import { DocsLayout } from 'fumadocs-ui/layouts/docs'
import { source } from '@/lib/source'
import { PairLogo } from '@pair/brand'
import type { ReactNode } from 'react'
import { logoLabel, localePath, type Locale } from '@/lib/locale'
import { LanguageSwitch } from './language-switch'
import { docsSections } from '@/lib/docs-labels'

export function Documentation({ children, locale }: { children: ReactNode; locale: Locale }) {
  const tree = source.getPageTree(locale)
  const sections = locale === 'en' ? undefined : docsSections[locale]
  const childrenWithLabels = sections
    ? tree.children.map(node => {
        if (node.type !== 'folder' || !node.index) return node
        const slug = node.index.url.split('/').at(-1)
        const name = slug ? sections[slug] : undefined
        return name ? { ...node, name } : node
      })
    : tree.children
  return (
    <DocsLayout
      tree={{ ...tree, children: childrenWithLabels }}
      nav={{
        url: localePath('/', locale),
        title: <PairLogo label={logoLabel[locale]} variant='navbar' />,
        children: <LanguageSwitch locale={locale} />,
      }}>
      {children}
    </DocsLayout>
  )
}
