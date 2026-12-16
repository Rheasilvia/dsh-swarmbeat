import {
  assignSwarmSettingsField,
  DEFAULT_SWARM_SETTINGS_VALUES,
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
] as const

export type PlaygroundSettingsPreset = (typeof PLAYGROUND_SETTINGS_PRESETS)[number]

export interface MockSettingsFormState {
  readonly preset: PlaygroundSettingsPreset
  readonly snapshot: SwarmSettingsFormSnapshot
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
      const user: Partial<SwarmSettingsValues> = {
        maxLiveWorkers: 12,
        defaultWorkspaceMode: 'share',
        channels: false,
        variant: 'sizing',
      }
      return {
        preset,
        snapshot: {
          status: 'ready',
          value: mergeUserOverrides(base, user),
          base,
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
