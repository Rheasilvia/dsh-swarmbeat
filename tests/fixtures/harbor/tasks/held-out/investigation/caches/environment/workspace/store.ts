import { computeDeadlineMs, isExpired, type CacheEntry, type CacheMode } from './ttl.ts'
import { invalidateMatching } from './invalidation.ts'

export type TraceEvent =
  | {
      readonly op: 'set'
      readonly key: string
      readonly value: string
      readonly ttlSec: number
      readonly tags: readonly string[]
      readonly atMs: number
    }
  | { readonly op: 'invalidate'; readonly pattern: string; readonly atMs: number }
  | { readonly op: 'get'; readonly key: string; readonly atMs: number }

export function replayTrace(
  events: readonly TraceEvent[],
  mode: CacheMode,
): {
  readonly reads: Array<{
    readonly key: string
    readonly atMs: number
    readonly value: string | null
  }>
  readonly final: Record<string, string>
} {
  const entries = new Map<string, CacheEntry>()
  const reads: Array<{
    readonly key: string
    readonly atMs: number
    readonly value: string | null
  }> = []
  for (const event of events) {
    if (event.op === 'set') {
      entries.set(event.key, {
        value: event.value,
        tags: event.tags,
        deadlineMs: computeDeadlineMs(event.atMs, event.ttlSec, mode),
      })
    } else if (event.op === 'invalidate') {
      invalidateMatching(entries, event.pattern, mode)
    } else if (event.op === 'get') {
      const hit = entries.get(event.key)
      const value = hit && !isExpired(hit, event.atMs) ? hit.value : null
      reads.push({ key: event.key, atMs: event.atMs, value })
    }
  }
  const final: Record<string, string> = {}
  for (const [key, entry] of [...entries.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (!isExpired(entry, 6000)) final[key] = entry.value
  }
  return { reads, final }
}
