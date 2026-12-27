import type { Context } from '@deepseek-ai/cordis'
import type { SessionEvent, SessionHeader, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { z } from 'zod'
import {
  isSwarmSettingsInvocation,
  NullableSwarmProjectionSnapshotSchema,
  SWARM_PRIMARY_COMMAND,
  SwarmActivationProjectionSchema,
  SwarmProjectionSnapshotSchema,
  type SwarmActivationProjection,
  type SwarmProjectionSnapshot,
} from '@shared'

export const SWARM_PLUGIN_RECORD_TYPE = 'plugin:agy-swarm/state' as const
export const SWARM_ACTIVATION_PROJECTION_KEY = 'agySwarmActivation' as const

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    agySwarm: SessionProjectionSummaryExcluded<SwarmProjectionSnapshot> | null
    agySwarmActivation: SwarmActivationProjection
  }
}

interface SwarmActivationProjectionState {
  readonly isRoot: boolean
  readonly minOwnSeq: number
  readonly pending: readonly string[]
  readonly seen: readonly string[]
  readonly lastCompletedSeq: number | null
}

const SwarmActivationStateSchema: z.ZodType<SwarmActivationProjectionState> = z.object({
  isRoot: z.boolean(),
  minOwnSeq: z.number().int().min(0),
  pending: z.array(z.string().min(1)),
  seen: z.array(z.string().min(1)),
  lastCompletedSeq: SwarmActivationProjectionSchema,
})

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRootSessionHeader(header: SessionHeader): boolean {
  const fields = header as { readonly origin?: unknown; readonly parentSession?: unknown }
  return fields.origin === undefined && fields.parentSession === undefined
}

function initSwarmActivationState(
  header: SessionHeader,
  inheritedEventCount: SessionLogOffset,
): SwarmActivationProjectionState {
  const minOwnSeq =
    typeof inheritedEventCount === 'number' &&
    Number.isSafeInteger(inheritedEventCount) &&
    inheritedEventCount > 0
      ? inheritedEventCount
      : 0
  return {
    isRoot: isRootSessionHeader(header),
    minOwnSeq,
    pending: [],
    seen: [],
    lastCompletedSeq: null,
  }
}

function isEligibleActivationCommandRun(name: unknown, args: unknown): boolean {
  if (name !== SWARM_PRIMARY_COMMAND) return false
  if (args !== undefined && typeof args !== 'string') return false
  return !isSwarmSettingsInvocation(name, args)
}

function applySwarmActivationEvent(
  state: SwarmActivationProjectionState,
  event: SessionEvent,
): SwarmActivationProjectionState {
  if (!state.isRoot) return state
  const seq = Number(event.seq)
  if (!Number.isSafeInteger(seq) || seq < state.minOwnSeq) return state

  if (event.type === 'session/end-seed') {
    if (isPlainRecord(event.data) && event.data['inherited'] === true) {
      return {
        isRoot: true,
        minOwnSeq: seq + 1,
        pending: [],
        seen: [],
        lastCompletedSeq: null,
      }
    }
    return state
  }

  if (event.type === 'command/run') {
    if (!isPlainRecord(event.data)) return state
    const commandId = event.data['commandId']
    if (typeof commandId !== 'string' || commandId.length === 0) return state
    if (state.seen.includes(commandId)) {
      if (!state.pending.includes(commandId)) return state
      return {
        ...state,
        pending: state.pending.filter((id) => id !== commandId),
      }
    }
    const eligible = isEligibleActivationCommandRun(event.data['name'], event.data['args'])
    return {
      ...state,
      seen: [...state.seen, commandId],
      ...(eligible ? { pending: [...state.pending, commandId] } : {}),
    }
  }

  if (event.type === 'command/done') {
    if (!isPlainRecord(event.data)) return state
    const commandId = event.data['commandId']
    if (typeof commandId !== 'string' || commandId.length === 0) return state
    if (!state.pending.includes(commandId)) {
      if (state.seen.includes(commandId)) return state
      return {
        ...state,
        seen: [...state.seen, commandId],
      }
    }
    const remainingPending = state.pending.filter((id) => id !== commandId)
    const succeeded = event.data['kind'] === 'success'
    return {
      ...state,
      pending: remainingPending,
      lastCompletedSeq: succeeded ? seq : state.lastCompletedSeq,
    }
  }

  return state
}

export function registerSwarmProjection(ctx: Context): () => void {
  const fiber = ctx.inject(['sessionProjections'], (scope) => {
    const legacyRegistration = scope.sessionProjections.register<
      'agySwarm',
      SwarmProjectionSnapshot | null
    >({
      key: 'agySwarm',
      stateVersion: 1,
      stateSchema: NullableSwarmProjectionSnapshotSchema,
      init: () => null,
      apply: (state, event) => {
        const record = pluginRecordOf(event)
        if (record === undefined || record.type !== SWARM_PLUGIN_RECORD_TYPE) {
          return state
        }
        const parsed = SwarmProjectionSnapshotSchema.safeParse(record.data)
        return parsed.success ? parsed.data : state
      },
      wire: {
        viewSchema: NullableSwarmProjectionSnapshotSchema,
        view: (state) => state,
        summary: false,
      },
    })

    const activationRegistration = scope.sessionProjections.register<
      'agySwarmActivation',
      SwarmActivationProjectionState
    >({
      key: SWARM_ACTIVATION_PROJECTION_KEY,
      stateVersion: 1,
      stateSchema: SwarmActivationStateSchema,
      init: initSwarmActivationState,
      apply: applySwarmActivationEvent,
      wire: {
        viewSchema: SwarmActivationProjectionSchema,
        view: (state) => state.lastCompletedSeq,
        summary: true,
      },
    })

    scope.effect(() => () => {
      void legacyRegistration.then((handle) => handle.dispose())
      void activationRegistration.then((handle) => handle.dispose())
    })
  })
  return () => {
    void fiber.dispose()
  }
}
