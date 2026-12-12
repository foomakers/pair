import type { LandingProps } from './copy'
import type { ReactNode } from 'react'
import { BoltIcon, BookIcon, SlidersIcon, LinkIcon } from '@pair/brand'

interface Feature {
  name: string
  description: string
  accent: string
  icon: ReactNode
}

export function FeaturesSection({ t }: LandingProps) {
  const FEATURES: Feature[] = [
    {
      name: t.featuresName1,
      description: t.featuresDescription1,
      accent: 'from-pair-blue to-pair-teal',
      icon: <BoltIcon className='h-6 w-6' />,
    },
    {
      name: t.featuresName2,
      description: t.featuresDescription2,
      accent: 'from-pair-teal to-pair-blue',
      icon: <BookIcon className='h-6 w-6' />,
    },
    {
      name: t.featuresName3,
      description: t.featuresDescription3,
      accent: 'from-pair-blue to-pair-teal',
      icon: <SlidersIcon className='h-6 w-6' />,
    },
    {
      name: t.featuresName4,
      description: t.featuresDescription4,
      accent: 'from-pair-blue to-pair-teal',
      icon: <LinkIcon className='h-6 w-6' />,
    },
  ]

  return (
    <section aria-label={t.featuresLabel} className='px-6 py-20 md:py-28'>
      <div className='mx-auto max-w-6xl'>
        <h2 className='mb-4 text-center font-sans text-3xl font-extrabold md:text-5xl'>
          {t.whatYouGet}
        </h2>
        <p className='mx-auto mb-16 max-w-xl text-center text-pair-text-muted-light dark:text-pair-text-muted-dark'>
          {t.featuresIntro}
        </p>
        <div className='grid gap-8 sm:grid-cols-2'>
          {FEATURES.map(feature => (
            <div
              key={feature.name}
              className='card-glow group rounded-2xl border border-pair-border-light bg-pair-bg-light p-8 dark:border-pair-border-dark dark:bg-pair-bg-dark'>
              <div className='mb-4 flex items-center gap-3'>
                <div className='text-pair-blue'>{feature.icon}</div>
                <div
                  className={`h-1 w-8 rounded-full bg-gradient-to-r ${feature.accent} transition-all duration-300 group-hover:w-16`}
                />
              </div>
              <h3 className='mb-2 font-sans text-lg font-bold'>{feature.name}</h3>
              <p className='text-sm text-pair-text-muted-light dark:text-pair-text-muted-dark'>
                {feature.description}
              </p>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
