'use client'

import { Children, useId, useState, type ReactNode } from 'react'

export interface TreeNodeProps {
  label: string
  children?: ReactNode
}

export function TreeNode({ label, children }: TreeNodeProps) {
  const [expanded, setExpanded] = useState(false)
  const groupId = useId()

  if (Children.toArray(children).length === 0) {
    return (
      <li className='pair-tree-node-leaf' tabIndex={0}>
        {label}
      </li>
    )
  }

  return (
    <li className='pair-tree-node'>
      <button
        className='pair-tree-node-toggle'
        type='button'
        aria-expanded={expanded}
        aria-controls={groupId}
        onClick={() => setExpanded(!expanded)}
        onKeyDown={event => {
          if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
            event.preventDefault()
            setExpanded(event.key === 'ArrowRight')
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
