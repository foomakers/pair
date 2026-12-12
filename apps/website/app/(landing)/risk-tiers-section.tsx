import type { LandingProps } from './copy'
import { localePath } from '../../lib/locale'
import { Button } from '@pair/brand'
import { URLS } from './constants'

export function RiskTiersSection({ t, locale }: LandingProps) {
  return (
    <section aria-label={t.riskLabel} className='px-6 py-16 text-center md:py-20'>
      <div className='mx-auto max-w-2xl'>
        <h2 className='mb-4 font-sans text-2xl font-extrabold md:text-3xl'>{t.riskTitle}</h2>
        <p className='mb-8 text-pair-text-muted-light dark:text-pair-text-muted-dark'>
          {t.riskIntro}
        </p>
        <Button
          as='a'
          variant='outline'
          href={localePath(URLS.TAG_AUTOMATION, locale)}
          className='inline-flex min-h-[44px] items-center justify-center rounded-xl px-6 py-2 text-sm'>
          {t.howTagsDriveQuality}
        </Button>
      </div>
    </section>
  )
}
