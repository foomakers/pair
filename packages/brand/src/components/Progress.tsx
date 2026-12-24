export interface ProgressProps {
  done: number
  total: number
}

export function Progress({ done, total }: ProgressProps) {
  const completed = total === 0 ? 0 : done
  const percent = total === 0 ? 0 : (completed / total) * 100

  return (
    <span className='pair-progress'>
      <span aria-hidden>{`${completed}/${total}`}</span>
      <span
        className='pair-progress-track'
        role='progressbar'
        aria-label='Progress'
        aria-valuenow={completed}
        aria-valuemax={total}
        aria-valuetext={`${completed} of ${total}`}>
        <span className='pair-progress-fill' style={{ inlineSize: `${percent}%` }} />
      </span>
    </span>
  )
}
