import type { Context } from '@deepseek-ai/cordis'
import type { Session as SessionInterface, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'
import * as sessionExports from '@deepseek-ai/dsh-session'
import type * as sessionStore from '@deepseek-ai/dsh-session-store'
import {
  NullableSwarmProjectionSnapshotSchema,
  SwarmProjectionSnapshotSchema,
  type SwarmProjectionSnapshot,
} from '@shared'

type SessionRecords = Pick<typeof sessionStore, 'appendPluginRecord' | 'pluginRecordOf'>

function hasSessionRecords(exports: object): exports is SessionRecords {
  return (
    'appendPluginRecord' in exports &&
    typeof exports.appendPluginRecord === 'function' &&
    'pluginRecordOf' in exports &&
    typeof exports.pluginRecordOf === 'function'
  )
}

const { appendPluginRecord, pluginRecordOf } = hasSessionRecords(sessionExports)
  ? sessionExports
  : await import('@deepseek-ai/dsh-session-store')

export const SWARM_PLUGIN_RECORD_TYPE = 'plugin:agy-swarm/state' as const

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    'plugin:agy-swarm/state': SwarmProjectionSnapshot
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    agySwarm: SessionProjectionSummaryExcluded<SwarmProjectionSnapshot> | null
  }
}

export function registerSwarmProjection(ctx: Context): () => void {
  const fiber = ctx.inject(['sessionProjections'], (scope) => {
    const registration = scope.sessionProjections.register<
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
    scope.effect(() => () => {
      void registration.then((handle) => handle.dispose())
    })
  })
  return () => {
    void fiber.dispose()
  }
}

export function publishSwarmProjection(
  session: SessionInterface | undefined,
  snapshot: SwarmProjectionSnapshot,
): SessionSeq | null {
  if (session === undefined) return null
  try {
    return appendPluginRecord(session, SWARM_PLUGIN_RECORD_TYPE, snapshot)
  } catch {
    return null
  }
}
