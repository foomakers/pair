import { Button, DashboardSurface } from '@pair/brand'
import type { Bucket, Period } from './fleet'
import type { FleetView } from './use-fleet'

interface Trend {
  buckets: Bucket[]
  period: Period
}

export function summary({ measured, estimated, unknown }: Omit<Bucket, 'start'>) {
  return `${measured} measured · ${estimated} estimated · ${unknown} missing`
}

function TrendChart({ buckets, period }: Trend) {
  const first = Date.parse(buckets[0]!.start)
  const span = Date.parse(buckets.at(-1)!.start) - first
  const interval = period === 'day' ? 3600000 : 86400000
  const peak = Math.max(1, ...buckets.map(b => b.measured + b.estimated))
  const points = buckets.map(bucket => {
    const time = Date.parse(bucket.start)
    const x = span ? 4 + (472 * (time - first)) / span : 240
    const y = 94 - (84 * (bucket.measured + bucket.estimated)) / peak
    const label = period === 'day' ? bucket.start.slice(11, 16) : bucket.start.slice(5, 10)
    return { time, x, y, label, description: `${label} · ${summary(bucket)}` }
  })
  const ticks = Math.min(4, span / interval)
  const labels = Array.from({ length: ticks + 1 }, (_, i) => {
    const date = new Date(first + Math.round(((span / interval) * i) / (ticks || 1)) * interval)
    return period === 'day' ? date.toISOString().slice(11, 16) : date.toISOString().slice(5, 10)
  })
  return (
    <div>
      <svg
        viewBox='0 0 480 100'
        preserveAspectRatio='none'
        className='h-24 w-full text-pair-teal'
        role='img'
        aria-label={`Tokens in UTC. ${points.map(p => p.description).join('. ')}`}>
        <defs>
          <linearGradient
            id='token-fill'
            gradientUnits='userSpaceOnUse'
            x1='0'
            x2='0'
            y1='0'
            y2='100'>
            <stop stopColor='var(--pair-teal)' stopOpacity='.45' />
            <stop offset='1' stopColor='var(--pair-blue)' stopOpacity='.04' />
          </linearGradient>
        </defs>
        <path
          d='M0 10h480M0 52h480M0 94h480'
          className='stroke-pair-text-dark/20'
          strokeDasharray='3 5'
        />
        {points.map(({ time, x, y, description }, index) => {
          const prev = points[index - 1]
          return (
            <g key={time}>
              {prev && time - prev.time === interval && (
                <>
                  <path
                    d={`M${prev.x} ${prev.y} L${x} ${y} V100 H${prev.x}Z`}
                    fill='url(#token-fill)'
                  />
                  <line
                    x1={prev.x}
                    y1={prev.y}
                    x2={x}
                    y2={y}
                    stroke='currentColor'
                    strokeWidth='2.5'
                  />
                </>
              )}
              <circle cx={x} cy={y} r='3' fill='currentColor'>
                <title>{description}</title>
              </circle>
            </g>
          )
        })}
      </svg>
      <div className='mt-2 flex justify-between px-6 font-mono text-xs text-pair-text-dark/80'>
        {labels.map(label => (
          <span key={label}>{label}</span>
        ))}
      </div>
    </div>
  )
}

export function Tokens({ buckets, period, navigate }: Trend & { navigate: FleetView['navigate'] }) {
  const total = { measured: 0, estimated: 0, unknown: 0 }
  for (const b of buckets) {
    total.measured += b.measured
    total.estimated += b.estimated
    total.unknown += b.unknown
  }
  const today = period === 'day'
  const known = total.measured + total.estimated
  return (
    <DashboardSurface
      role='region'
      aria-label='Tokens'
      className='flex min-h-64 flex-col justify-between gap-4 overflow-hidden !bg-pair-bg-dark pb-4 pt-5 !text-pair-text-dark'>
      <div className='px-6'>
        <div className='flex flex-wrap items-center justify-between gap-1'>
          <h2 className='text-lg font-bold tracking-tight'>
            {today ? 'Tokens today' : 'Last 7 days'}
          </h2>
          <Button
            variant='ghost'
            className='border-none !px-0 text-sm text-pair-teal hover:!bg-pair-border-dark'
            onClick={() => navigate({ period: today ? 'week' : 'day' })}>
            {today ? 'Last 7 days' : 'Today'} →
          </Button>
        </div>
        {buckets.length ? (
          <>
            <p className='text-3xl font-bold tracking-tight'>{known.toLocaleString('en-US')}</p>
            <p className='mt-2 text-xs text-pair-teal'>{summary(total)} · UTC</p>
          </>
        ) : (
          <p className='mt-4 text-sm text-pair-teal'>No token data for this period.</p>
        )}
      </div>
      {buckets.length > 0 && <TrendChart buckets={buckets} period={period} />}
    </DashboardSurface>
  )
}
