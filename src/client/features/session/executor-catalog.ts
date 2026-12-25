import type { SwarmCatalogModel, SwarmModelEffortOption } from '@shared'

export type SwarmSettingsCatalogStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface SwarmSettingsCatalogState {
  readonly status: SwarmSettingsCatalogStatus
  readonly models: readonly SwarmCatalogModel[]
  readonly unavailableProviders: readonly string[]
  readonly error: boolean
}

export const IDLE_SWARM_SETTINGS_CATALOG: SwarmSettingsCatalogState = {
  status: 'idle',
  models: [],
  unavailableProviders: [],
  error: false,
}

export function encodeExecutorModelKey(provider: string, model: string): string {
  return provider.length === 0 && model.length === 0 ? '' : JSON.stringify([provider, model])
}

export function decodeExecutorModelKey(
  raw: string,
): { readonly provider: string; readonly model: string } | null {
  if (raw.length === 0) return { provider: '', model: '' }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string'
    ) {
      return { provider: parsed[0], model: parsed[1] }
    }
    return null
  } catch {
    return null
  }
}

export function findCatalogModel(
  models: readonly SwarmCatalogModel[],
  provider: string,
  model: string,
): SwarmCatalogModel | undefined {
  return models.find((entry) => entry.provider === provider && entry.id === model)
}

export function formatExecutorModelLabel(
  entry: SwarmCatalogModel,
  models: readonly SwarmCatalogModel[],
): string {
  const duplicateLabel = models.some(
    (other) =>
      other !== entry && (other.id === entry.id || other.display_name === entry.display_name),
  )
  const label =
    entry.display_name && entry.display_name !== entry.id
      ? `${entry.display_name} (${entry.id})`
      : entry.id
  return duplicateLabel ? `${entry.provider} · ${label}` : `${entry.provider}: ${label}`
}

export interface ExecutorEffortChoices {
  readonly mode: 'inherit' | 'ready' | 'empty' | 'unavailable-metadata' | 'unknown-model'
  readonly options: readonly SwarmModelEffortOption[]
  readonly savedEffortMissing: boolean
}

export function resolveExecutorEffortChoices(
  provider: string,
  model: string,
  effort: string,
  catalog: SwarmSettingsCatalogState,
): ExecutorEffortChoices {
  if (provider.length === 0 && model.length === 0) {
    const seen = new Map<string, SwarmModelEffortOption>()
    for (const entry of catalog.models) {
      if (entry.metadata_status !== 'ready') continue
      for (const opt of entry.efforts) {
        if (!seen.has(opt.id)) seen.set(opt.id, opt)
      }
    }
    const options = [...seen.values()]
    return {
      mode: 'inherit',
      options,
      savedEffortMissing: catalog.status === 'ready' && effort.length > 0 && !seen.has(effort),
    }
  }
  const found = findCatalogModel(catalog.models, provider, model)
  if (!found) {
    return { mode: 'unknown-model', options: [], savedEffortMissing: false }
  }
  if (found.metadata_status === 'unavailable') {
    return { mode: 'unavailable-metadata', options: [], savedEffortMissing: false }
  }
  if (found.efforts.length === 0) {
    return {
      mode: 'empty',
      options: [],
      savedEffortMissing: effort.length > 0,
    }
  }
  return {
    mode: 'ready',
    options: found.efforts,
    savedEffortMissing: effort.length > 0 && !found.efforts.some((opt) => opt.id === effort),
  }
}

export function isSavedExecutorModelMissing(
  provider: string,
  model: string,
  catalog: SwarmSettingsCatalogState,
): boolean {
  if (catalog.status !== 'ready' || (provider.length === 0 && model.length === 0)) return false
  return findCatalogModel(catalog.models, provider, model) === undefined
}
