export function refunds(
  events: readonly { id: number; account: string; cents: number; state: string }[],
) {
  return events
}
