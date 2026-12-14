import { retry, type Attempt } from './retry.ts'

export interface Receipt extends Attempt {
  id: string
  receivedAt: number
  destination?: string
  expiresAt?: number
}

export function planRetries(records: readonly Receipt[], through: number) {
  return records.flatMap((record) => {
    const next = retry(record)
    if (!next) return []
    const dueAt = record.receivedAt + next.delay
    if (dueAt > through) return []
    return [{ id: record.id, attempt: record.attempt + 1, dueAt, headers: next.headers }]
  })
}
