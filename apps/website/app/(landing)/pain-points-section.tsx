import type { LandingProps } from './copy'
import type { ReactNode } from 'react'
import { Card, GridPlusIcon, ShieldCheckIcon, FolderIcon, SlidersIcon } from '@pair/brand'

interface PainPoint {
  question: string
  detail: string
  icon: ReactNode
}

export function PainPointsSection({ t }: LandingProps) {
  const PAIN_POINTS: PainPoint[] = [
    {
      question: t.painQuestion1,
      detail: t.painDetail1,
      icon: <GridPlusIcon className='h-6 w-6' />,
    },
    {
      question: t.painQuestion2,
      detail: t.painDetail2,
      icon: <ShieldCheckIcon className='h-6 w-6' />,
    },
    {
      question: t.painQuestion3,
      detail: t.painDetail3,
      icon: <FolderIcon className='h-6 w-6' />,
    },
    {
      question: t.painQuestion4,
      detail: t.painDetail4,
      icon: <SlidersIcon className='h-6 w-6' />,
    },
  ]

  return (
    <section aria-label={t.painLabel} className='px-6 py-20 md:py-28'>
      <div className='mx-auto max-w-5xl'>
        <h2 className='mb-4 text-center font-sans text-2xl font-extrabold md:text-3xl'>
          <span className='gradient-text'>{t.soundFamiliar}</span>
        </h2>
        <p className='mx-auto mb-12 max-w-md text-center text-pair-text-muted-light dark:text-pair-text-muted-dark'>
          {t.painIntro}
        </p>
        <div className='grid gap-6 md:grid-cols-2'>
          {PAIN_POINTS.map(point => (
            <Card
              key={point.question}
              variant='glow'
              className='bg-pair-bg-light dark:bg-pair-bg-dark'>
              <div className='mb-3 text-pair-blue'>{point.icon}</div>
              <p className='mb-2 font-sans text-lg font-bold text-pair-text-light dark:text-pair-text-dark'>
                {point.question}
              </p>
              <p className='text-sm text-pair-text-muted-light dark:text-pair-text-muted-dark'>
                {point.detail}
              </p>
            </Card>
          ))}
        </div>
      </div>
    </section>
  )
}
