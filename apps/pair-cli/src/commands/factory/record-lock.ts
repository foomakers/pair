import { factoryLineKey, recordFactoryStart } from '@pair/workflows'
import { acquireCardLock } from '../run/card-lock'

export async function withFactoryRecordLock<T>(
  at: Parameters<typeof recordFactoryStart>[1],
  action: () => Promise<T>,
): Promise<T> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const acquired = acquireCardLock({
      workingArea: at.workingArea,
      card: `${factoryLineKey(at)}-record`,
    })
    if (acquired.kind === 'acquired') {
      try {
        return await action()
      } finally {
        acquired.lock.release()
      }
    }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`Timed out acquiring factory record lock for '${at.line}'`)
}
