export interface CacheEntry {
  readonly value: string
  readonly tags: readonly string[]
  readonly deadlineMs: number
}

export type CacheMode = 'edge' | 'origin'

export function computeDeadlineMs(
  writtenAtMs: number,
  ttlSeconds: number,
  mode: CacheMode,
): number {
  if (mode === 'edge') {
    return writtenAtMs + ttlSeconds * 100
  }
  return writtenAtMs + ttlSeconds * 1000
}

export function isExpired(entry: CacheEntry, nowMs: number): boolean {
  return nowMs >= entry.deadlineMs
}
