import type { SwarmCatalogModel } from '@shared'
import {
  assignSwarmSettingsField,
  DEFAULT_SWARM_SETTINGS_VALUES,
  type SwarmSettingsCatalogState,
  type SwarmSettingsFormSnapshot,
  type SwarmSettingsMutationOp,
  type SwarmSettingsValues,
} from '@client/ui'

export const PLAYGROUND_SETTINGS_PRESETS = [
  'writable',
  'read-only',
  'unavailable',
  'reset-to-base',
  'save-refusal',
  'catalog-partial',
  'catalog-empty',
  'catalog-unavailable',
] as const

export type PlaygroundSettingsPreset = (typeof PLAYGROUND_SETTINGS_PRESETS)[number]

export interface MockSettingsFormState {
  readonly preset: PlaygroundSettingsPreset
  readonly snapshot: SwarmSettingsFormSnapshot
  readonly catalog: SwarmSettingsCatalogState
}

const SAMPLE_CATALOG_MODELS: readonly SwarmCatalogModel[] = [
  {
    provider: 'prov-a',
    id: 'shared/alpha',
    display_name: 'Alpha',
    efforts: [
      { id: 'low', name: 'Low' },
      { id: 'high', name: 'High' },
    ],
    defaultEffort: 'low',
    metadata_status: 'ready',
  },
  {
    provider: 'prov-b',
    id: 'shared/alpha',
    display_name: 'Alpha',
    efforts: [{ id: 'high', name: 'High' }],
    metadata_status: 'ready',
  },
  {
    provider: 'prov-b',
    id: 'group/cli-pool',
    display_name: 'CLI Pool',
    efforts: [
      { id: 'low', name: 'Low' },
      { id: 'medium', name: 'Medium' },
      { id: 'high', name: 'High' },
    ],
    defaultEffort: 'medium',
    metadata_status: 'ready',
  },
  {
    provider: 'prov-a',
    id: 'plain-model',
    display_name: 'Plain Model',
    efforts: [],
    metadata_status: 'ready',
  },
]

const READY_CATALOG: SwarmSettingsCatalogState = {
  status: 'ready',
  models: SAMPLE_CATALOG_MODELS,
  unavailableProviders: [],
  error: false,
}

type MutableSwarmSettingsValues = {
  -readonly [K in keyof SwarmSettingsValues]: SwarmSettingsValues[K]
}

export function isPlaygroundSettingsPreset(value: string): value is PlaygroundSettingsPreset {
  return PLAYGROUND_SETTINGS_PRESETS.some((preset) => preset === value)
}

function mergeUserOverrides(
  base: SwarmSettingsValues,
  user: Partial<SwarmSettingsValues> | undefined,
): SwarmSettingsValues {
  if (user === undefined) return base
  return {
    enabled: user.enabled ?? base.enabled,
    dataDir: user.dataDir ?? base.dataDir,
    maxLiveWorkers: user.maxLiveWorkers ?? base.maxLiveWorkers,
    defaultWorkspaceMode: user.defaultWorkspaceMode ?? base.defaultWorkspaceMode,
    channels: user.channels ?? base.channels,
    variant: user.variant ?? base.variant,
    executorProvider: user.executorProvider ?? base.executorProvider,
    executorModel: user.executorModel ?? base.executorModel,
    executorEffort: user.executorEffort ?? base.executorEffort,
  }
}

export function createMockSettingsFormState(
  preset: PlaygroundSettingsPreset,
): MockSettingsFormState {
  const base = DEFAULT_SWARM_SETTINGS_VALUES
  switch (preset) {
    case 'writable':
      return {
        preset,
        catalog: READY_CATALOG,
        snapshot: {
          status: 'ready',
          value: base,
          base,
          user: undefined,
          revision: 1,
          writable: true,
        },
      }
    case 'read-only':
      return {
        preset,
        catalog: READY_CATALOG,
        snapshot: {
          status: 'ready',
          value: base,
          base,
          user: undefined,
          revision: 1,
          writable: false,
        },
      }
    case 'unavailable':
      return {
        preset,
        catalog: READY_CATALOG,
        snapshot: {
          status: 'unavailable',
          value: undefined,
          base: undefined,
          user: undefined,
          revision: undefined,
          writable: false,
        },
      }
    case 'reset-to-base': {
      const parentBase: SwarmSettingsValues = {
        ...base,
        executorProvider: 'prov-b',
        executorModel: 'group/cli-pool',
        executorEffort: 'medium',
      }
      const user: Partial<SwarmSettingsValues> = {
        maxLiveWorkers: 12,
        defaultWorkspaceMode: 'share',
        channels: false,
        variant: 'sizing',
        executorProvider: 'prov-a',
        executorModel: 'shared/alpha',
        executorEffort: 'high',
      }
      return {
        preset,
        catalog: READY_CATALOG,
        snapshot: {
          status: 'ready',
          value: mergeUserOverrides(parentBase, user),
          base: parentBase,
          user,
          revision: 1,
          writable: true,
        },
      }
    }
    case 'save-refusal': {
      const user: Partial<SwarmSettingsValues> = {
        maxLiveWorkers: 6,
      }
      return {
        preset,
        catalog: READY_CATALOG,
        snapshot: {
          status: 'ready',
          value: mergeUserOverrides(base, user),
          base,
          user,
          revision: 4,
          writable: true,
        },
      }
    }
    case 'catalog-partial':
      return {
        preset,
        catalog: {
          status: 'ready',
          models: [
            ...SAMPLE_CATALOG_MODELS.slice(0, 2),
            {
              provider: 'prov-b',
              id: 'meta-broken',
              display_name: 'Meta Broken',
              efforts: [],
              metadata_status: 'unavailable',
            },
          ],
          unavailableProviders: ['offline-provider'],
          error: false,
        },
        snapshot: {
          status: 'ready',
          value: {
            ...base,
            executorProvider: 'offline-provider',
            executorModel: 'retired-model',
            executorEffort: 'high',
          },
          base,
          user: {
            executorProvider: 'offline-provider',
            executorModel: 'retired-model',
            executorEffort: 'high',
          },
          revision: 2,
          writable: true,
        },
      }
    case 'catalog-empty':
      return {
        preset,
        catalog: {
          status: 'ready',
          models: [],
          unavailableProviders: [],
          error: false,
        },
        snapshot: {
          status: 'ready',
          value: base,
          base,
          user: undefined,
          revision: 1,
          writable: true,
        },
      }
    case 'catalog-unavailable':
      return {
        preset,
        catalog: {
          status: 'error',
          models: [],
          unavailableProviders: [],
          error: true,
        },
        snapshot: {
          status: 'ready',
          value: {
            ...base,
            executorProvider: 'prov-b',
            executorModel: 'group/cli-pool',
            executorEffort: 'high',
          },
          base,
          user: {
            executorProvider: 'prov-b',
            executorModel: 'group/cli-pool',
            executorEffort: 'high',
          },
          revision: 2,
          writable: true,
        },
      }
  }
}

function applyMutationOp(
  draftUser: Partial<MutableSwarmSettingsValues>,
  op: SwarmSettingsMutationOp,
): boolean {
  const field = op.path[0]
  if (op.op === 'unset') {
    delete draftUser[field]
    return true
  }
  return assignSwarmSettingsField(draftUser, field, op.value)
}

export function reloadMockSettingsCatalog(state: MockSettingsFormState): MockSettingsFormState {
  return {
    ...state,
    catalog: READY_CATALOG,
  }
}

export function applyMockSettingsMutation(
  state: MockSettingsFormState,
  ops: readonly SwarmSettingsMutationOp[],
  expectedRevision: number | undefined,
): { readonly accepted: boolean; readonly nextState: MockSettingsFormState } {
  const { snapshot, preset } = state
  if (snapshot.status !== 'ready' || !snapshot.writable || snapshot.base === undefined) {
    return { accepted: false, nextState: state }
  }
  const currentRevision = snapshot.revision ?? 1
  if (
    preset === 'save-refusal' ||
    (expectedRevision !== undefined && expectedRevision !== currentRevision)
  ) {
    return {
      accepted: false,
      nextState: {
        ...state,
        snapshot: {
          ...snapshot,
          revision: currentRevision + 1,
        },
      },
    }
  }
  const nextUserDraft: Partial<MutableSwarmSettingsValues> = { ...snapshot.user }
  for (const op of ops) {
    if (!applyMutationOp(nextUserDraft, op)) {
      return { accepted: false, nextState: state }
    }
  }
  const hasOverrides = Object.keys(nextUserDraft).length > 0
  const nextUser: Partial<SwarmSettingsValues> | undefined = hasOverrides
    ? nextUserDraft
    : undefined
  return {
    accepted: true,
    nextState: {
      ...state,
      snapshot: {
        ...snapshot,
        value: mergeUserOverrides(snapshot.base, nextUser),
        user: nextUser,
        revision: currentRevision + 1,
      },
    },
  }
}
