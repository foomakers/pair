import type { LandingProps } from './copy'
import { localePath } from '../../lib/locale'
import type { ReactNode } from 'react'
import { Button, RocketIcon, MapIcon, CodeIcon, CheckCircleIcon } from '@pair/brand'
import { URLS } from './constants'

interface Phase {
  step: string
  name: string
  description: string
  icon: ReactNode
}

export function LifecycleSection({ t, locale }: LandingProps) {
  const PHASES: Phase[] = [
    {
      step: '01',
      name: t.lifecycleName1,
      description: t.lifecycleDescription1,
      icon: <RocketIcon className='h-5 w-5' />,
    },
    {
      step: '02',
      name: t.lifecycleName2,
      description: t.lifecycleDescription2,
      icon: <MapIcon className='h-5 w-5' />,
    },
    {
      step: '03',
      name: t.lifecycleName3,
      description: t.lifecycleDescription3,
      icon: <CodeIcon className='h-5 w-5' />,
    },
    {
      step: '04',
      name: t.lifecycleName4,
      description: t.lifecycleDescription4,
      icon: <CheckCircleIcon className='h-5 w-5' />,
    },
  ]

  return (
    <section aria-label={t.lifecycleLabel} className='relative overflow-hidden px-6 py-20 md:py-28'>
      <div className='absolute inset-0 bg-gradient-to-b from-pair-border-light via-pair-bg-light to-pair-border-light dark:from-pair-border-dark dark:via-pair-bg-dark dark:to-pair-border-dark' />
      <div className='relative mx-auto max-w-6xl'>
        <h2 className='mb-4 text-center font-sans text-3xl font-extrabold md:text-5xl'>
          {t.oneLifecycleFromIdea}
        </h2>
        <p className='mx-auto mb-12 max-w-2xl text-center text-pair-text-muted-light dark:text-pair-text-muted-dark'>
          {t.phasesIntro}
        </p>
        <div className='mx-auto mb-12 max-w-4xl rounded-2xl bg-white p-4 shadow-sm md:p-6'>
          <img
            src={
              locale === 'en'
                ? '/diagrams/lifecycle-overview.svg'
                : `/diagrams/lifecycle-overview.${locale}.svg`
            }
            alt={t.lifecycleAlt}
            className='h-auto w-full'
            width={1080}
            height={380}
          />
        </div>
        <div className='grid gap-6 md:grid-cols-4'>
          {PHASES.map((phase, i) => (
            <div
              key={phase.name}
              className={`card-glow relative flex flex-col rounded-2xl border border-pair-border-light bg-pair-bg-light p-6 dark:border-pair-border-dark dark:bg-pair-bg-dark ${i < PHASES.length - 1 ? 'phase-connector' : ''}`}>
              <span className='mb-3 inline-flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-pair-blue to-pair-teal font-mono text-sm font-bold text-white'>
                {phase.step}
              </span>
              <h3 className='mb-1 font-sans text-lg font-bold'>{phase.name}</h3>
              <div className='mb-2 text-pair-teal'>{phase.icon}</div>
              <p className='text-sm text-pair-text-muted-light dark:text-pair-text-muted-dark'>
                {phase.description}
              </p>
            </div>
          ))}
        </div>
        <div className='mt-12 text-center'>
          <Button
            as='a'
            variant='outline'
            href={localePath(URLS.LIFECYCLE, locale)}
            className='inline-flex min-h-[48px] items-center justify-center rounded-xl px-8 py-3 text-base'>
            {t.exploreTheLifecycle}
          </Button>
        </div>
      </div>
    </section>
  )
}
