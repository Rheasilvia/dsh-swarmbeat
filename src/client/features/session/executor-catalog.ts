import type {
  SwarmCatalogModel,
  SwarmModelEffortOption,
  SwarmSessionExecutorSnapshot,
} from '@shared'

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

export interface SwarmSessionExecutorState {
  readonly status: SwarmSettingsCatalogStatus
  readonly snapshot: SwarmSessionExecutorSnapshot | undefined
  readonly saving: boolean
}

export const IDLE_SWARM_SESSION_EXECUTOR: SwarmSessionExecutorState = {
  status: 'idle',
  snapshot: undefined,
  saving: false,
}

export type SwarmExecutorSaveResult = 'saved' | 'stale' | 'invalid' | 'failed'

export function encodeExecutorModelKey(provider: string, model: string): string {
  return !provider && !model ? '' : JSON.stringify([provider, model])
}

export function formatExecutorModelLabel(entry: SwarmCatalogModel): string {
  const id = entry.id.trim() === entry.id ? entry.id : JSON.stringify(entry.id)
  const label =
    entry.display_name && entry.display_name !== entry.id ? `${entry.display_name} (${id})` : id
  return `${entry.provider} · ${label}`
}

export function collectFollowRootEfforts(
  models: readonly SwarmCatalogModel[],
): readonly SwarmModelEffortOption[] {
  return [
    ...new Map(
      models.flatMap((m) =>
        m.metadata_status === 'ready' ? m.efforts.map((o) => [o.id, o] as const) : [],
      ),
    ).values(),
  ]
}
