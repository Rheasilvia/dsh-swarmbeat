export type Entry = {
  feed: string
  id: number
  revision: number
  account: string
  cents: number
  state: string
  shares?: readonly (readonly [string, number])[]
  reverses?: number
}

export function settled(events: readonly Entry[]) {
  const latest = new Map<string, Entry>()
  for (const row of events) {
    const key = JSON.stringify([row.feed, row.id])
    if ((latest.get(key)?.revision ?? -Infinity) <= row.revision) latest.set(key, row)
  }
  return [...latest.values()].filter((row) => row.state === 'settled')
}

export function split(cents: number, weights: readonly (readonly [string, number])[]) {
  const shares = new Map<string, number>()
  let sum = 0
  for (const [account, weight] of weights) {
    shares.set(account, (shares.get(account) ?? 0) + weight)
    sum += weight
  }
  const allocated = new Map<string, number>()
  let remaining = cents
  const priority = [...shares].map(([account, weight]) => {
    const product = cents * weight
    const floor = Math.floor(product / sum)
    allocated.set(account, floor)
    remaining -= floor
    return { account, remainder: product % sum }
  })
  for (const { account } of priority
    .sort((a, b) => b.remainder - a.remainder)
    .slice(0, remaining)) {
    allocated.set(account, (allocated.get(account) ?? 0) + 1)
  }
  return [...allocated].filter(([, amount]) => amount > 0)
}

export function credits(sale: Entry): [string, number][] {
  return sale.shares?.length ? split(sale.cents, sale.shares) : [[sale.account, sale.cents]]
}

export function totals(rows: [string, number][]) {
  const result = new Map<string, number>()
  for (const [account, amount] of rows) result.set(account, (result.get(account) ?? 0) + amount)
  return [...result.keys()].sort().map((key) => [key, result.get(key)])
}

export function sales(events: readonly Entry[]) {
  return totals(
    settled(events)
      .filter((row) => row.cents > 0)
      .flatMap(credits),
  )
}
