import type { ComponentPropsWithoutRef } from 'react'

export type DashboardSurfaceProps = ComponentPropsWithoutRef<'div'>

export function DashboardSurface({ className, ...props }: DashboardSurfaceProps) {
  return (
    <div {...props} className={['pair-dashboard-surface', className].filter(Boolean).join(' ')} />
  )
}
