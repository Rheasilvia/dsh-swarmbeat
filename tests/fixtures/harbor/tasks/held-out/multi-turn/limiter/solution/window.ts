export interface BucketOutcome {
  readonly allowed: boolean
  readonly remaining: number
  readonly resetAt: number | null
}

const WINDOW_MS = 500
const BURST_CAP = 3

export function consumeWindow(
  buckets: Map<string, number[]>,
  key: string,
  at: number,
  cost: number,
): BucketOutcome {
  const cutoff = at - WINDOW_MS
  const active = (buckets.get(key) ?? []).filter((ts) => ts > cutoff)
  if (!Number.isInteger(cost) || cost < 1 || cost > BURST_CAP) {
    buckets.set(key, active)
    return {
      allowed: false,
      remaining: Math.max(0, BURST_CAP - active.length),
      resetAt: null,
    }
  }
  if (active.length + cost <= BURST_CAP) {
    for (let i = 0; i < cost; i++) active.push(at)
    buckets.set(key, active)
    const oldest = active[0] ?? at
    return {
      allowed: true,
      remaining: BURST_CAP - active.length,
      resetAt: oldest + WINDOW_MS,
    }
  }
  buckets.set(key, active)
  const needed = active.length + cost - BURST_CAP
  const release = active[needed - 1] ?? at
  return {
    allowed: false,
    remaining: Math.max(0, BURST_CAP - active.length),
    resetAt: release + WINDOW_MS,
  }
}
