import { copy } from './copy'
import type { Locale } from '../../lib/locale'
import { LanguageSwitch } from '../../components/language-switch'
import { GitHubIcon, ThemeToggle } from '@pair/brand'
import { URLS } from './constants'
import { HeroSection } from './hero-section'
import { WhatsNewBanner } from './whats-new-banner'
import { PainPointsSection } from './pain-points-section'
import { WorksWithSection } from './works-with-section'
import { DemoSection } from './demo-section'
import { AudienceTracksSection } from './audience-tracks-section'
import { LifecycleSection } from './lifecycle-section'
import { ModesSection } from './modes-section'
import { DeliverySection } from './delivery-section'
import { RiskTiersSection } from './risk-tiers-section'
import { FeaturesSection } from './features-section'
import { OpenSourceSection } from './open-source-section'
import { CTASection } from './cta-section'

export function Landing({ locale }: { locale: Locale }) {
  const t = copy[locale]
  return (
    <main className='min-h-screen bg-pair-bg-light text-pair-text-light dark:bg-pair-bg-dark dark:text-pair-text-dark'>
      <div className='absolute left-4 top-4 z-50'>
        <LanguageSwitch locale={locale} />
      </div>
      <header>
        <a
          href={URLS.GITHUB_REPO}
          aria-label={t.openAlt}
          className='fixed right-16 top-4 z-50 inline-flex h-10 w-10 items-center justify-center rounded-xl border border-pair-border-light bg-pair-bg-light/80 backdrop-blur-sm hover:bg-slate-100 dark:border-pair-border-dark dark:bg-pair-bg-dark/80 dark:hover:bg-slate-800'>
          <GitHubIcon className='h-5 w-5' />
        </a>
        <ThemeToggle lightLabel={t.light} darkLabel={t.dark} />
      </header>
      <HeroSection t={t} locale={locale} />
      <div className='gradient-line mx-auto max-w-4xl' />
      <WhatsNewBanner t={t} locale={locale} />
      <PainPointsSection t={t} locale={locale} />
      <WorksWithSection t={t} locale={locale} />
      <LifecycleSection t={t} locale={locale} />
      <ModesSection t={t} locale={locale} />
      <DeliverySection t={t} locale={locale} />
      <DemoSection t={t} locale={locale} />
      <RiskTiersSection t={t} locale={locale} />
      <AudienceTracksSection t={t} locale={locale} />
      <FeaturesSection t={t} locale={locale} />
      <OpenSourceSection t={t} locale={locale} />
      <CTASection t={t} locale={locale} />
    </main>
  )
}
