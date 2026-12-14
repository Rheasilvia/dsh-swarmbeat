import type { CacheEntry, CacheMode } from './ttl.ts'

export function matchesPattern(pattern: string, tag: string, mode: CacheMode): boolean {
  if (mode === 'origin' && pattern.endsWith('*')) {
    return tag.startsWith(pattern.slice(0, -1))
  }
  return tag === pattern
}

export function invalidateMatching(
  entries: Map<string, CacheEntry>,
  pattern: string,
  mode: CacheMode,
): void {
  for (const [key, entry] of entries.entries()) {
    if (entry.tags.some((tag) => matchesPattern(pattern, tag, mode))) {
      entries.delete(key)
    }
  }
}
