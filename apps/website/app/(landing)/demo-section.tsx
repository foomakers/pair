import type { LandingProps } from './copy'
export function DemoSection({ t }: LandingProps) {
  return (
    <section aria-label={t.demoLabel} className='px-6 py-20 md:py-28'>
      <div className='mx-auto max-w-4xl'>
        <h2 className='sr-only'>{t.demoLabel}</h2>
        <div className='relative aspect-video overflow-hidden rounded-2xl bg-[#0a0d14]'>
          {/* Video: hidden when prefers-reduced-motion */}
          <video
            className='demo-video h-full w-full object-contain'
            src='/demo.mp4'
            poster='/demo-poster.png'
            autoPlay
            muted
            loop
            playsInline
            aria-label={t.demoAlt}
          />
          {/* Static fallback: shown only when prefers-reduced-motion */}
          <img
            className='demo-poster absolute inset-0 hidden h-full w-full object-contain'
            src='/demo-poster.png'
            alt={t.demoAlt}
          />
        </div>
      </div>
    </section>
  )
}
