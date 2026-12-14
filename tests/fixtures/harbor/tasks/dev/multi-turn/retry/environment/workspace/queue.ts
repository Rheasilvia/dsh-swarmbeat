import { retry, type Attempt } from './retry.ts'

export interface Receipt extends Attempt {
  id: string
  receivedAt: number
  destination?: string
  expiresAt?: number
}

function snapshot(records: readonly Receipt[]) {
  const winners = new Map<string, Receipt>()
  for (const record of records) {
    const current = winners.get(record.id)
    if (current && current.attempt > record.attempt) continue
    winners.delete(record.id)
    winners.set(record.id, record)
  }
  return [...winners.values()]
}

interface Job<T> {
  destination: string
  readyAt: number
  notBefore: number
  deadline: number
  payload: T
}

function dispatch<T>(jobs: Job<T>[]) {
  const pending = [...jobs]
  const starts: number[] = []
  const byDestination = new Map<string, number[]>()
  const output: (T & { dueAt: number })[] = []

  while (pending.length) {
    const globalSlot = (starts.at(-2) ?? -100) + 100
    const choices = pending.map((job, index) => {
      const local = byDestination.get(job.destination) ?? []
      const localSlot = (local.at(-2) ?? -1000) + 1000
      const dueAt = Math.max(job.readyAt, job.notBefore, globalSlot, localSlot)
      return { job, index, dueAt, last: local.at(-1) ?? -1, local }
    })
    const next = choices
      .filter(({ job, dueAt }) => dueAt <= job.deadline)
      .sort(
        (a, b) =>
          a.dueAt - b.dueAt ||
          a.last - b.last ||
          a.job.readyAt - b.job.readyAt ||
          a.index - b.index,
      )[0]
    if (!next) break
    pending.splice(next.index, 1)
    starts.push(next.dueAt)
    next.local.push(next.dueAt)
    byDestination.set(next.job.destination, next.local)
    output.push({ ...next.job.payload, dueAt: next.dueAt })
  }
  return output
}

export function planRetries(records: readonly Receipt[], through: number) {
  const winners = snapshot(records)
  const jobs = winners.flatMap((record) => {
    const next = retry(record)
    if (!next) return []
    return [
      {
        destination: record.destination ?? record.id,
        readyAt: record.receivedAt + next.delay,
        notBefore: 0,
        deadline: through,
        payload: { id: record.id, attempt: record.attempt + 1, headers: next.headers },
      },
    ]
  })
  return dispatch(jobs)
}
