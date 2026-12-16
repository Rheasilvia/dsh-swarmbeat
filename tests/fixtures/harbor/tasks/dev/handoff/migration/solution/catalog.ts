import { lookup } from './v1.ts'

export type CatalogRecord = {
  readonly key: string
  readonly value: number
  readonly removed: boolean
  readonly rev?: number
}

export type MigrationPlan = {
  readonly active: Record<string, number>
  readonly tombstones: string[]
  readonly ignored: number
  readonly dropped: number
  readonly renames: Record<string, number>
}

type KeyState = {
  value: number | null
  rev: number
  rawNormalized: string
  everActive: boolean
}

function stripLegacyPrefix(normalized: string): string {
  if (!normalized.startsWith('legacy/')) return normalized
  const rest = normalized.slice('legacy/'.length)
  if (!rest || rest.includes('/')) return normalized
  return rest
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function planMigration(records: readonly CatalogRecord[]): MigrationPlan {
  const states = new Map<string, KeyState>()
  const renameCounts = new Map<string, number>()
  let ignored = 0
  let dropped = 0
  for (const record of records) {
    const rawNormalized = lookup(record.key)
    const stripped = stripLegacyPrefix(rawNormalized)
    if (stripped.startsWith('tmp:')) {
      dropped++
      continue
    }
    const canonical =
      stripped === 'oak:17' ? 'district-43' : stripped === 'pine:09' ? 'oak:17' : stripped
    const rev = record.rev ?? 0
    const prev = states.get(canonical)
    if (prev !== undefined) {
      if (rev < prev.rev) {
        ignored++
        continue
      }
      if (
        rev === prev.rev &&
        canonical === 'district-43' &&
        prev.rawNormalized === 'district-43' &&
        rawNormalized === 'oak:17'
      ) {
        ignored++
        continue
      }
    }
    states.set(canonical, {
      value: record.removed ? null : record.value,
      rev,
      rawNormalized,
      everActive: (prev?.everActive ?? false) || !record.removed,
    })
    if (rawNormalized !== canonical) {
      renameCounts.set(canonical, (renameCounts.get(canonical) ?? 0) + 1)
    }
  }
  const activeEntries: [string, number][] = []
  const tombstones: string[] = []
  for (const [key, state] of states) {
    if (state.value !== null) activeEntries.push([key, state.value])
    else if (state.everActive) tombstones.push(key)
  }
  tombstones.sort(compareCodeUnits)
  return {
    active: Object.fromEntries(activeEntries),
    tombstones,
    ignored,
    dropped,
    renames: Object.fromEntries(renameCounts),
  }
}

export function migrate(records: readonly CatalogRecord[]): Record<string, number> {
  return planMigration(records).active
}
