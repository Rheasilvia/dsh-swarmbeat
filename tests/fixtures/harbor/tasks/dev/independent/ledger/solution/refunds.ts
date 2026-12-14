export function refunds(
  events: readonly { id: number; account: string; cents: number; state: string }[],
) {
  const totals = new Map<string, number>()
  for (const { state, account, cents } of new Map(events.map((e) => [e.id, e])).values()) {
    if (state === 'settled' && cents < 0)
      totals.set(account, (totals.get(account) ?? 0) + Math.abs(cents))
  }
  return [...totals.keys()].sort().map((key) => [key, totals.get(key)])
}
