import { retry, type Attempt } from './retry.ts'

export interface Receipt extends Attempt {
  id: string
  receivedAt: number
}

export function planRetries(records: readonly Receipt[], through: number) {
  const latest = new Map<string, Receipt>()
  for (const record of records) {
    const previous = latest.get(record.id)
    if (previous && previous.attempt > record.attempt) continue
    latest.delete(record.id)
    latest.set(record.id, record)
  }
  return Array.from(latest.values())
    .flatMap((record) => {
      const next = retry(record)
      if (!next) return []
      const dueAt = record.receivedAt + next.delay
      if (dueAt > through) return []
      return [{ id: record.id, attempt: record.attempt + 1, dueAt, headers: next.headers }]
    })
    .sort((a, b) => a.dueAt - b.dueAt)
}
