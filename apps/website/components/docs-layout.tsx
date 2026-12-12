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
  type Node = (typeof tree.children)[number]

  function localizeNode(node: Node): Node {
    if (node.type === 'page') {
      const slug = node.url.split('/').at(-1)
      return {
        ...node,
        name: (slug && sections?.[slug]) || node.name,
        url: localePath(node.url, locale),
      }
    }
    if (node.type !== 'folder') return node
    const slug = node.index?.url.split('/').at(-1)
    return {
      ...node,
      name: (slug && sections?.[slug]) || node.name,
      children: node.children.map(localizeNode),
    }
  }

  const childrenWithLabels = sections ? tree.children.map(localizeNode) : tree.children
  return (
    <DocsLayout
      tree={{ ...tree, children: childrenWithLabels }}
      nav={{
        url: localePath('/', locale),
        title: <PairLogo label={logoLabel[locale]} variant='navbar' />,
        children: <LanguageSwitch locale={locale} align='right' />,
      }}>
      {children}
    </DocsLayout>
  )
}
