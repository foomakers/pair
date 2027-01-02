'use client'

import { Children, useId, useState, type CSSProperties, type ReactNode } from 'react'

export interface TreeNodeProps {
  label: string
  style?: CSSProperties
  onExpandedChange?: (expanded: boolean) => void
  children?: ReactNode
}

export function TreeNode({ label, children, style, onExpandedChange }: TreeNodeProps) {
  const [expanded, setExpanded] = useState(false)
  const groupId = useId()
  function expand(next: boolean) {
    setExpanded(next)
    onExpandedChange?.(next)
  }

  if (Children.toArray(children).length === 0) {
    return (
      <li className='pair-tree-node-leaf' style={style} tabIndex={0}>
        {label}
      </li>
    )
  }

  return (
    <li className='pair-tree-node' style={style}>
      <button
        className='pair-tree-node-toggle'
        type='button'
        aria-expanded={expanded}
        aria-controls={groupId}
        onClick={() => expand(!expanded)}
        onKeyDown={event => {
          if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
            event.preventDefault()
            expand(event.key === 'ArrowRight')
          }
        }}>
        <span className='pair-tree-node-chevron' aria-hidden />
        {label}
      </button>
      <ul className='pair-tree-node-children' id={groupId} hidden={!expanded}>
        {children}
      </ul>
    </li>
  )
}
