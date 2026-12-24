import { CORE_LOCALE_ENTRIES } from './core.ts'
import { EXTENDED_LOCALE_ENTRIES } from './extended.ts'

export const SWARM_LOCALE_NAMESPACE = 'agy-swarm' as const

const ALL_ENTRIES = [...CORE_LOCALE_ENTRIES, ...EXTENDED_LOCALE_ENTRIES] as const

export type SwarmLocaleKey = (typeof ALL_ENTRIES)[number][0]

function buildLocaleMap(column: 1 | 2): Record<SwarmLocaleKey, string> {
  const out = {} as Record<SwarmLocaleKey, string>
  for (const entry of ALL_ENTRIES) {
    out[entry[0]] = entry[column]
  }
  return out
}

export const zh: Record<SwarmLocaleKey, string> = buildLocaleMap(1)
export const en: Record<SwarmLocaleKey, string> = buildLocaleMap(2)
