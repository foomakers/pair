import type { LandingProps } from './copy'
import { localePath } from '../../lib/locale'
import type { ReactNode } from 'react'
import { Button, CodeIcon, ShieldCheckIcon, CheckCircleIcon, FolderIcon } from '@pair/brand'
import { URLS } from './constants'

interface Step {
  name: string
  description: string
  icon: ReactNode
}

export function DeliverySection({ t, locale }: LandingProps) {
  const STEPS: Step[] = [
    {
      name: t.deliveryName1,
      description: t.deliveryDescription1,
      icon: <CodeIcon className='h-6 w-6' />,
    },
    {
      name: t.deliveryName2,
      description: t.deliveryDescription2,
      icon: <ShieldCheckIcon className='h-6 w-6' />,
    },
    {
      name: t.deliveryName3,
      description: t.deliveryDescription3,
      icon: <CheckCircleIcon className='h-6 w-6' />,
    },
    {
      name: t.deliveryName4,
      description: t.deliveryDescription4,
      icon: <FolderIcon className='h-6 w-6' />,
    },
  ]

  return (
    <section
      aria-label={t.deliveryLabel}
      className='border-y border-pair-border-light px-6 py-20 dark:border-pair-border-dark md:py-28'>
      <div className='mx-auto max-w-6xl'>
        <h2 className='mb-4 text-center font-sans text-3xl font-extrabold md:text-5xl'>
          {t.aiShouldNotGrade}
        </h2>
        <p className='mx-auto mb-16 max-w-xl text-center text-pair-text-muted-light dark:text-pair-text-muted-dark'>
          {t.deliveryIntro}
        </p>
        <div className='grid gap-8 sm:grid-cols-2'>
          {STEPS.map(step => (
            <div
              key={step.name}
              className='card-glow rounded-2xl border border-pair-border-light bg-pair-bg-light p-8 dark:border-pair-border-dark dark:bg-pair-bg-dark'>
              <div className='mb-4 text-pair-blue'>{step.icon}</div>
              <h3 className='mb-2 font-sans text-lg font-bold'>{step.name}</h3>
              <p className='text-sm text-pair-text-muted-light dark:text-pair-text-muted-dark'>
                {step.description}
              </p>
            </div>
          ))}
        </div>
        <div className='mt-12 text-center'>
          <Button
            as='a'
            variant='outline'
            href={localePath(URLS.DELIVERY_WORKFLOW, locale)}
            className='inline-flex min-h-[48px] items-center justify-center rounded-xl px-8 py-3 text-base'>
            {t.seeTheDeliveryWorkflow}
          </Button>
        </div>
      </div>
    </section>
  )
}
