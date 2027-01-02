'use client'

import { useId, useState, type KeyboardEvent, type ReactNode } from 'react'

export interface SegmentedTab {
  id: string
  label: string
  content: ReactNode
}

export interface SegmentedTabsProps {
  label: string
  tabs: readonly SegmentedTab[]
  onSelect?: (id: string) => void
}

function tabIndexForKey(key: string, index: number, count: number) {
  switch (key) {
    case 'ArrowRight':
      return (index + 1) % count
    case 'ArrowLeft':
      return (index + count - 1) % count
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return undefined
  }
}

function useTabSelection({ tabs, onSelect }: SegmentedTabsProps) {
  const scope = useId()
  const [selectedId, setSelectedId] = useState(tabs[0]?.id)
  const selected = Math.max(
    0,
    tabs.findIndex(tab => tab.id === selectedId),
  )

  function select(id: string) {
    setSelectedId(id)
    onSelect?.(id)
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = tabIndexForKey(event.key, index, tabs.length)
    if (next === undefined) return
    event.preventDefault()
    select(tabs[next]!.id)
    event.currentTarget.ownerDocument.getElementById(`${scope}-tab-${next}`)?.focus()
  }

  return { scope, selected, select, navigate }
}

export function SegmentedTabs(props: SegmentedTabsProps) {
  const { label, tabs } = props
  const { scope, selected, select, navigate } = useTabSelection(props)
  if (tabs.length === 0) return null
  return (
    <div>
      <div className='pair-segmented-tabs' role='tablist' aria-label={label}>
        {tabs.map((tab, index) => (
          <button
            key={tab.id}
            type='button'
            role='tab'
            id={`${scope}-tab-${index}`}
            aria-controls={`${scope}-panel-${index}`}
            aria-selected={index === selected}
            tabIndex={index === selected ? 0 : -1}
            onClick={() => select(tab.id)}
            onKeyDown={event => navigate(event, index)}>
            {tab.label}
          </button>
        ))}
      </div>
      {tabs.map((tab, index) => (
        <div
          key={tab.id}
          className='pair-segmented-tab-panel'
          role='tabpanel'
          id={`${scope}-panel-${index}`}
          aria-labelledby={`${scope}-tab-${index}`}
          hidden={index !== selected}
          tabIndex={0}>
          {tab.content}
        </div>
      ))}
    </div>
  )
}
