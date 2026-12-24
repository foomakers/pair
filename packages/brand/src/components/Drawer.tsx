'use client'

import { useId, useRef, type ReactNode } from 'react'

export interface DrawerProps {
  title: string
  trigger: string
  children: ReactNode
}

export function Drawer({ title, trigger, children }: DrawerProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const triggerButton = useRef<HTMLButtonElement>(null)
  const titleId = useId()

  return (
    <>
      <button
        ref={triggerButton}
        className='pair-drawer-button'
        type='button'
        aria-haspopup='dialog'
        onClick={() => dialog.current?.showModal()}>
        {trigger}
      </button>
      <dialog
        ref={dialog}
        className='pair-drawer'
        aria-labelledby={titleId}
        onClose={() => triggerButton.current?.focus()}>
        <header className='pair-drawer-header'>
          <h2 id={titleId}>{title}</h2>
          <button
            className='pair-drawer-button'
            type='button'
            onClick={() => dialog.current?.close()}>
            Close
          </button>
        </header>
        <div className='pair-drawer-content'>{children}</div>
      </dialog>
    </>
  )
}
