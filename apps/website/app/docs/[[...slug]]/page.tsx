import { DocsBody, DocsDescription, DocsPage, DocsTitle } from 'fumadocs-ui/page'
import { source } from '@/lib/source'
import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import defaultMdxComponents from 'fumadocs-ui/mdx'
import { PairLogo } from '@pair/brand'
import { localePath, type Locale } from '@/lib/locale'
import { docsLabels } from '@/lib/docs-labels'

interface PageProps {
  params: Promise<{ slug?: string[]; locale?: Locale }>
}

export default async function Page(props: PageProps) {
  const { slug, locale = 'en' } = await props.params
  const page = source.getPage(slug, locale)
  if (!page) notFound()
  const MDX = page.data.body
  const fallback = locale !== 'en' && !page.file.locale
  const { a: Anchor, Card } = defaultMdxComponents
  const lang = page.file.locale ?? 'en'
  return (
    <DocsPage toc={page.data.toc}>
      {fallback && (
        <aside className='mb-5 rounded-lg border p-4'>
          {docsLabels[locale].fallback}{' '}
          <a className='underline' hrefLang='en' lang='en' href={localePath(page.url, 'en')}>
            English
          </a>
        </aside>
      )}
      <DocsTitle lang={lang}>{page.data.title}</DocsTitle>
      <DocsDescription lang={lang}>{page.data.description}</DocsDescription>
      <DocsBody lang={lang}>
        <MDX
          components={{
            ...defaultMdxComponents,
            PairLogo,
            Card: ({ href, ...rest }) => (
              <Card {...rest} {...(href ? { href: localePath(href, locale) } : {})} />
            ),
            a: ({ href, ...rest }) => <Anchor {...rest} href={href && localePath(href, locale)} />,
          }}
        />
      </DocsBody>
    </DocsPage>
  )
}

export function generateStaticParams() {
  return source.getPages().map(({ slugs }) => ({ slug: slugs }))
}

export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const { slug, locale = 'en' } = await props.params
  const page = source.getPage(slug, locale)
  if (!page) notFound()
  const { title, description } = page.data
  const languages = Object.fromEntries(
    source.getLanguages().flatMap(({ language }) => {
      const alternate = source.getPage(slug, language)
      return alternate && (language === 'en' || alternate.file.locale)
        ? [[language, alternate.url]]
        : []
    }),
  )
  return {
    title,
    description,
    alternates: { languages, canonical: page.file.locale ? page.url : localePath(page.url, 'en') },
    openGraph: {
      title,
      description,
      locale: page.file.locale ?? 'en',
      images: ['/social-preview.png'],
    },
    twitter: { title, description, card: 'summary_large_image', images: ['/social-preview.png'] },
  }
}
