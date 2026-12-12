import type { LandingProps } from './copy'
import { localePath } from '../../lib/locale'
import { URLS } from './constants'

export function WhatsNewBanner({ t, locale }: LandingProps) {
  return (
    <section
      aria-label={t.whatsLabel}
      className='border-b border-pair-border-light px-6 py-4 text-center text-sm dark:border-pair-border-dark'>
      <h2 className='inline font-sans font-bold'>{t.releaseTitle}</h2>{' '}
      <span className='text-pair-text-muted-light dark:text-pair-text-muted-dark'>
        {t.releaseSummary}
      </span>{' '}
      <a
        href={localePath(URLS.WHATS_NEW, locale)}
        className='font-medium text-pair-blue underline underline-offset-4'>
        {t.readNews}
      </a>
    </section>
  )
}
