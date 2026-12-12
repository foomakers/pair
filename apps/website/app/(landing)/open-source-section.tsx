import type { LandingProps } from './copy'
import { localePath } from '../../lib/locale'
import { Button, GitHubIcon } from '@pair/brand'
import { URLS } from './constants'

export function OpenSourceSection({ t, locale }: LandingProps) {
  return (
    <section
      aria-label={t.openLabel}
      className='border-t border-pair-border-light px-6 py-20 text-center dark:border-pair-border-dark'>
      <h2 className='mb-4 font-sans text-3xl font-extrabold md:text-4xl'>{t.openSource}</h2>
      <p className='mb-8 text-pair-text-muted-light dark:text-pair-text-muted-dark'>{t.license}</p>
      <Button
        as='a'
        variant='outline'
        href={localePath(URLS.GITHUB_REPO, locale)}
        target='_blank'
        rel='noopener noreferrer'
        className='inline-flex min-h-[48px] items-center gap-3 rounded-xl px-6 py-3'
        aria-label={t.openAlt}>
        <GitHubIcon width={22} height={22} />
        foomakers/pair
      </Button>
      <p className='mt-6 text-sm text-pair-text-muted-light dark:text-pair-text-muted-dark'>
        {t.airGapped}{' '}
        <a
          href={localePath(URLS.GITHUB_RELEASES, locale)}
          target='_blank'
          rel='noopener noreferrer'
          className='underline underline-offset-4'>
          {t.downloadTheManualZip}
        </a>
        .
      </p>
    </section>
  )
}
