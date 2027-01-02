import { CheckCircleIcon } from './Icons'

export interface StatusBadgeProps {
  state: string
}

interface BadgeAppearance {
  label: string
  icon: string | typeof CheckCircleIcon
  tone?: 'active' | 'danger' | 'success' | 'warning'
}

const badges: Record<string, BadgeAppearance> = {
  online: { label: 'Online', icon: CheckCircleIcon, tone: 'success' },
  unsupported: { label: 'Unsupported', icon: 'M8 3 2 13h12ZM8 7v2m0 2h.01', tone: 'warning' },
  running: { label: 'Running', icon: 'M8 2a6 6 0 1 1-6 6', tone: 'active' },
  parked: { label: 'Parked', icon: 'M6 4v8m4-8v8', tone: 'warning' },
  failed: { label: 'Failed', icon: 'm4 4 8 8m0-8-8 8', tone: 'danger' },
  done: { label: 'Done', icon: CheckCircleIcon, tone: 'success' },
  ok: { label: 'OK', icon: CheckCircleIcon, tone: 'success' },
  skipped: { label: 'Skipped', icon: 'm3 4 6 4-6 4zM12 4v8' },
  pending: { label: 'Pending', icon: 'M8 5v3l2 2m4-2a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z' },
  blocked: { label: 'Blocked', icon: 'M5 7V5a3 3 0 0 1 6 0v2M4 7h8v6H4z', tone: 'warning' },
  'needs-decision': {
    label: 'Needs decision',
    icon: 'M3 3h10v8H8l-3 3v-3H3zM6 7h4',
    tone: 'warning',
  },
  exhausted: { label: 'Exhausted', icon: 'M8 3 2 13h12ZM8 7v2m0 2h.01', tone: 'danger' },
  stale: { label: 'Stale', icon: 'M5 2h6v2L8 8l3 4v2H5v-2l3-4-3-4z', tone: 'warning' },
  offline: {
    label: 'Offline',
    icon: 'M3 3l10 10M5 10a5 5 0 0 1 2-1m4 1 1 1M3 7l2-1m3-1a8 8 0 0 1 5 2',
  },
}

const unknown: BadgeAppearance = {
  label: 'Unknown',
  icon: 'M6 5a2 2 0 1 1 3 2c-1 .5-1 1-1 2m0 3h.01',
}

export function StatusBadge({ state }: StatusBadgeProps) {
  const { label, icon: Icon, tone } = (Object.hasOwn(badges, state) && badges[state]) || unknown

  return (
    <span className='pair-status-badge' data-tone={tone}>
      {typeof Icon === 'string' ? (
        <svg viewBox='0 0 16 16' fill='none' stroke='currentColor' strokeWidth={1.5} aria-hidden>
          <path d={Icon} strokeLinecap='round' strokeLinejoin='round' />
        </svg>
      ) : (
        <Icon />
      )}
      {label}
    </span>
  )
}
