export interface BucketOutcome {
  readonly allowed: boolean
  readonly remaining: number
  readonly resetAt: number | null
}

export function consumeWindow(
  _buckets: Map<string, number[]>,
  _key: string,
  _at: number,
  _cost: number,
): BucketOutcome {
  return { allowed: true, remaining: 5, resetAt: 0 }
}
