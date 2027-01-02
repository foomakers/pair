import { Button, DashboardSurface } from '@pair/brand'
import { useEffect, useRef, useState } from 'react'
import type { FleetView, Route } from './use-fleet'

interface Result {
  label: string
  target: Partial<Route>
}

function results({ data, repos }: FleetView) {
  const items: Result[] = repos.map(repo => ({
    label: repo,
    target: { repo, page: 'Overview' },
  }))
  if (!data) return items
  for (const { runnerId } of data.machines) {
    items.push({
      label: `Machine ${runnerId}`,
      target: { page: 'Machines', machine: runnerId, run: '' },
    })
  }
  const seen = new Set<string>()
  for (const { repo, runKey, runId, card, workflow } of [...data.runs, ...data.attention]) {
    const key = `${repo}:${runKey}`
    if (seen.has(key)) continue
    seen.add(key)
    const target: Partial<Route> = { repo, page: 'Runs', run: runKey, machine: '' }
    const context = [workflow, repo].filter(Boolean).join(' · ')
    if (card) items.push({ label: `Card #${card} · ${context}`, target })
    items.push({ label: `Run ${runId} · ${context}`, target })
  }
  return items
}

function Palette({ view, close }: { view: FleetView; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const matches = results(view).filter(item =>
    item.label.toLowerCase().includes(text.trim().toLowerCase()),
  )

  useEffect(() => {
    const element = dialog.current!
    if (element.showModal) element.showModal()
    else element.open = true
    input.current?.focus()
    return () => element.close?.()
  }, [])

  function select(item: Result) {
    view.navigate(item.target)
    close()
  }

  return (
    <dialog
      ref={dialog}
      aria-label='Search Fleet'
      className='w-full max-w-lg rounded-pair bg-transparent p-0 backdrop:bg-pair-bg-dark/40 backdrop:backdrop-blur-sm'
      onKeyDown={event => {
        if (event.key === 'Escape') close()
      }}>
      <DashboardSurface>
        <div className='space-y-2 p-5'>
          <input
            type='search'
            aria-label='Search Fleet'
            placeholder='Search repositories, machines, cards and runs'
            ref={input}
            className='w-full rounded-lg border border-pair-border-light bg-transparent p-3 outline-pair-blue dark:border-pair-border-dark'
            onChange={event => setText(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && matches[0]) select(matches[0])
            }}
          />
          <Button
            variant='ghost'
            className='border-none !px-0 text-pair-blue dark:text-pair-teal'
            onClick={close}>
            Close
          </Button>
          {view.error && (
            <p>
              {view.error} · {view.data ? 'Cached results' : 'No live results'}
            </p>
          )}
        </div>
        <ul className='max-h-80 overflow-auto divide-y divide-pair-border-light border-t border-pair-border-light dark:divide-pair-border-dark dark:border-pair-border-dark'>
          {matches.map(({ label, target }) => (
            <li key={label + target.run}>
              <Button
                variant='ghost'
                className='w-full break-all !rounded-none border-none !p-5 text-left focus-visible:ring-inset'
                onClick={() => select({ label, target })}>
                {label}
              </Button>
            </li>
          ))}
          {!matches.length && <li className='p-5'>No matches</li>}
        </ul>
      </DashboardSurface>
    </dialog>
  )
}

export function Search({ view }: { view: FleetView }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setOpen(true)
      }
    }
    document.addEventListener('keydown', shortcut)
    return () => document.removeEventListener('keydown', shortcut)
  }, [])
  return (
    <>
      <Button
        aria-label='Search Fleet'
        aria-haspopup='dialog'
        variant='ghost'
        className='whitespace-nowrap border-none !px-2'
        onClick={() => setOpen(true)}>
        <span className='hidden sm:inline'>Search </span>
        <kbd>⌘K</kbd>
      </Button>
      {open && <Palette view={view} close={() => setOpen(false)} />}
    </>
  )
}
