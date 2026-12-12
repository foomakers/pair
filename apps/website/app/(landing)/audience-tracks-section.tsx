import type { LandingProps } from './copy'
import { localePath } from '../../lib/locale'
import type { ReactNode } from 'react'
import { Button, TerminalIcon, TeamIcon, BuildingIcon } from '@pair/brand'
import { URLS } from './constants'

interface AudienceTrack {
  audience: string
  icon: ReactNode
  pain: string
  solution: string
  cta: string
  href: string
}

export function AudienceTracksSection({ t, locale }: LandingProps) {
  const AUDIENCE_TRACKS: AudienceTrack[] = [
    {
      audience: t.solo,
      icon: <TerminalIcon className='h-7 w-7' />,
      pain: t.audiencePain1,
      solution: t.audienceSolution1,
      cta: t.getStarted,
      href: URLS.QUICKSTART,
    },
    {
      audience: t.team,
      icon: <TeamIcon className='h-7 w-7' />,
      pain: t.audiencePain2,
      solution: t.audienceSolution2,
      cta: t.audienceCta2,
      href: URLS.DOCS_TEAM,
    },
    {
      audience: t.organization,
      icon: <BuildingIcon className='h-7 w-7' />,
      pain: t.audiencePain3,
      solution: t.audienceSolution3,
      cta: t.audienceCta3,
      href: URLS.DOCS_ORG,
    },
  ]

  return (
    <section aria-label={t.audienceLabel} className='px-6 py-20 md:py-28'>
      <div className='mx-auto max-w-6xl'>
        <h2 className='mb-4 text-center font-sans text-3xl font-extrabold md:text-5xl'>
          {t.builtFor} <span className='gradient-text'>{t.everyScale}</span>
        </h2>
        <p className='mx-auto mb-16 max-w-xl text-center text-pair-text-muted-light dark:text-pair-text-muted-dark'>
          {t.audienceIntro}
        </p>
        <div className='grid gap-8 md:grid-cols-3'>
          {AUDIENCE_TRACKS.map(track => (
            <div
              key={track.audience}
              className='card-glow group flex flex-col rounded-2xl border border-pair-border-light bg-pair-bg-light p-8 dark:border-pair-border-dark dark:bg-pair-bg-dark'>
              <div className='mb-4 text-pair-blue'>{track.icon}</div>
              <h3 className='mb-3 font-sans text-xl font-bold'>{track.audience}</h3>
              <p className='mb-4 text-sm text-pair-text-muted-light dark:text-pair-text-muted-dark'>
                {track.pain}
              </p>
              <p className='mb-8 flex-1 text-sm'>{track.solution}</p>
              <Button
                as='a'
                variant='outline'
                href={localePath(track.href, locale)}
                className='inline-flex min-h-[44px] items-center justify-center rounded-xl px-4 py-2 text-sm group-hover:shadow-md'>
                {track.cta}
              </Button>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
