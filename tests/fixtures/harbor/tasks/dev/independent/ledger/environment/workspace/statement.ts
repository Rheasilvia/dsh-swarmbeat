import { type Entry, sales } from './sales.ts'
import { refunds } from './refunds.ts'
import { pathToFileURL } from 'node:url'

export function statement(events: readonly Entry[]) {
  const net = new Map(sales(events))
  for (const [key, debit] of refunds(events)) net.set(key, (net.get(key) ?? 0) - debit)
  return [...net.keys()]
    .sort()
    .filter((key) => net.get(key) !== 0)
    .map((key) => [key, net.get(key)])
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = { feed: 'east', state: 'settled', revision: 1, account: 'clearing' }
  console.log(
    statement([
      { ...base, id: 4, cents: -1, reverses: 0 },
      {
        ...base,
        id: 0,
        cents: 5,
        shares: [
          ['B', 1],
          ['A', 1],
        ],
      },
      { ...base, id: 5, cents: -1, reverses: 0 },
    ]),
  )
}
