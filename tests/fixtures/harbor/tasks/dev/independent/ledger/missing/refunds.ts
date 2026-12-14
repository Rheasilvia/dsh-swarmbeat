type Entry = {
  feed: string
  id: number
  state: string
  cents: number
  account: string
  reverses?: number
}

export function refunds(events: readonly Entry[]) {
  const amounts = new Map<string, number>()
  const latest = new Map(events.map((row) => [JSON.stringify([row.feed, row.id]), row]))
  for (const row of latest.values()) {
    if (row.cents >= 0 || row.state !== 'settled') continue
    const target =
      row.reverses === undefined
        ? row
        : events.find(
            (sale) =>
              sale.feed === row.feed &&
              sale.id === row.reverses &&
              sale.state === 'settled' &&
              sale.cents > 0,
          )
    if (target) amounts.set(target.account, (amounts.get(target.account) ?? 0) - row.cents)
  }
  return [...amounts.keys()].sort().map((key) => [key, amounts.get(key)])
}
