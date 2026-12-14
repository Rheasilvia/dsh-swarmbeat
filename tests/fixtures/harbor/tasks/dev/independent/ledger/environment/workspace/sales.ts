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

export function sales(_events: readonly Entry[]): [string, number][] {
  return []
}
