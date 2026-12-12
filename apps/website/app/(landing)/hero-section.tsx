import type { LandingProps } from './copy'
import { logoLabel, localePath } from '../../lib/locale'
import { PairLogo, Button } from '@pair/brand'
import { INSTALL_COMMAND, URLS } from './constants'

export function HeroSection({ t, locale }: LandingProps) {
  return (
    <section
      aria-label={t.heroLabel}
      className='relative flex flex-col items-center overflow-hidden px-6 pb-20 pt-28 text-center md:pb-28 md:pt-36'>
      <div className='hero-glow animate-float' />
      <PairLogo
        label={logoLabel[locale]}
        variant='full'
        animate
        size={120}
        className='relative z-10 mb-10'
      />
      <h1 className='relative z-10 font-sans text-5xl font-extrabold tracking-tight md:text-7xl lg:text-8xl'>
        {t.heroTitle} <span className='gradient-text'>{t.heroAccent}</span>
      </h1>
      <p className='relative z-10 mt-6 max-w-2xl text-lg text-pair-text-muted-light dark:text-pair-text-muted-dark md:text-xl'>
        <strong className='text-pair-text-light dark:text-pair-text-dark'>pair</strong>{' '}
        {t.heroIntro}
        <br />
        {t.assistedSupervisedOrAutonomous}
      </p>
      <p className='relative z-10 mt-2 text-xl font-bold md:text-2xl'>
        <span className='gradient-text'>{t.youDecideWhoDrives}</span>
      </p>
      <div className='relative z-10 mt-10'>
        <Button
          as='a'
          variant='primary'
          href={localePath(URLS.QUICKSTART, locale)}
          className='inline-flex min-h-[48px] items-center justify-center rounded-xl px-10 py-3 text-base shadow-lg shadow-pair-blue/25 hover:shadow-xl hover:shadow-pair-blue/30 hover:-translate-y-0.5'>
          {t.getStarted}
        </Button>
      </div>
      <p className='relative z-10 mt-8 text-sm text-pair-text-muted-light dark:text-pair-text-muted-dark'>
        <code className='rounded-lg border border-pair-border-light bg-pair-bg-light px-3 py-1.5 font-mono text-pair-text-light dark:border-pair-border-dark dark:bg-pair-bg-dark dark:text-pair-text-dark'>
          {INSTALL_COMMAND}
        </code>
      </p>
      <p className='relative z-10 mt-3 text-xs text-pair-text-muted-light dark:text-pair-text-muted-dark'>
        {t.claudeCodePluginOptional} <code className='font-mono'>/plugin install pair@pair</code>
      </p>
    </section>
  )
}
