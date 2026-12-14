import { retry, type Attempt } from './retry.ts'

export interface Receipt extends Attempt {
  id: string
  receivedAt: number
  destination?: string
  expiresAt?: number
}

export function planRetries(records: readonly Receipt[], through: number) {
  const latest = new Map<string, Receipt>()
  for (const record of records) {
    const previous = latest.get(record.id)
    if (previous && previous.attempt > record.attempt) continue
    latest.delete(record.id)
    latest.set(record.id, record)
  }
  const cooldowns = new Map<string, number>()
  for (const { id, destination = id, status, receivedAt, retryAfter } of latest.values()) {
    const seconds = retryAfter?.trim() ?? ''
    if (status !== 429 || !/^[0-9]+$/u.test(seconds) || Number(seconds) === 0) continue
    const until = receivedAt + Math.min(30, Number(seconds)) * 1000
    cooldowns.set(destination, Math.max(cooldowns.get(destination) ?? 0, until))
  }
  const waiting = Array.from(latest.values())
    .flatMap((record) => {
      const next = retry(record)
      if (!next) return []
      const ready = record.receivedAt + next.delay
      const destination = record.destination ?? record.id
      const dueAt = Math.max(ready, cooldowns.get(destination) ?? 0)
      if (dueAt > through) return []
      const row = { id: record.id, attempt: record.attempt + 1, dueAt, headers: next.headers }
      return [{ destination, ready, row, expiresAt: record.expiresAt ?? through }]
    })
    .sort((a, b) => a.ready - b.ready)
  const starts = new Map<string, number[]>()
  const sent: (typeof waiting)[number]['row'][] = []
  while (waiting.length) {
    const globalSlot = (sent.at(-2)?.dueAt ?? -100) + 100
    const choices = waiting.flatMap(({ destination, row, expiresAt }, index) => {
      const history = starts.get(destination) ?? []
      const localSlot = (history.at(-2) ?? -1000) + 1000
      const dueAt = Math.max(row.dueAt, globalSlot, localSlot)
      if (dueAt > expiresAt) return []
      return [{ index, history, destination, row, dueAt, last: history.at(-1) ?? -1 }]
    })
    const next = choices.sort((a, b) => a.dueAt - b.dueAt || a.last - b.last)[0]
    if (!next || next.dueAt > through) break
    waiting.splice(next.index, 1)
    next.history.push(next.dueAt)
    starts.set(next.destination, next.history)
    sent.push({ ...next.row, dueAt: next.dueAt })
  }
  return sent
}
