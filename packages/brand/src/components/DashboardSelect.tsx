import type { ComponentPropsWithoutRef } from 'react'

export interface DashboardSelectOption {
  value: string
  label: string
}

export interface DashboardSelectProps
  extends Omit<ComponentPropsWithoutRef<'select'>, 'children' | 'multiple' | 'size'> {
  label: string
  options: readonly DashboardSelectOption[]
  variant?: 'repository'
}

export function DashboardSelect({
  label,
  options,
  variant,
  className,
  ...props
}: DashboardSelectProps) {
  return (
    <select
      {...props}
      className={['pair-dashboard-select', className].filter(Boolean).join(' ')}
      aria-label={label}
      data-variant={variant}>
      {options.map(option => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  )
}
