import type { Context } from '@deepseek-ai/cordis'
import type { Session as SessionInterface, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { z } from 'zod'
import type {
  SwarmChannelInfo,
  SwarmLatestPostSummary,
  SwarmMemberView,
  SwarmProjectionSnapshot,
  WorkspaceDescriptor,
} from '../../protocol/index.ts'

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

const WorkspaceSchema = z
  .object({
    kind: z.enum(['inherit', 'share', 'branch']),
    path: z.string(),
    owned: z.boolean(),
    worktree: z.boolean().optional(),
    note: z.string().optional(),
  })
  .transform((value): WorkspaceDescriptor => {
    return {
      kind: value.kind,
      path: value.path,
      owned: value.owned,
      ...(value.worktree !== undefined ? { worktree: value.worktree } : {}),
      ...(value.note !== undefined ? { note: value.note } : {}),
    }
  })

const MemberViewSchema = z
  .object({
    name: z.string(),
    role: z.enum(['coordinator', 'worker', 'verifier', 'monitor', 'narrator']),
    state: z.enum(['working', 'waiting', 'stopped', 'killed']),
    status: z.enum(['starting', 'working', 'waiting', 'stopped']),
    paused: z.boolean(),
    finished: z.boolean(),
    parked_on: z.string(),
    read: z.number(),
    last_post: z.string(),
    model: z.string(),
    channels: z.array(z.string()),
    home_channel: z.string(),
    workspace: WorkspaceSchema.nullable(),
    fork_of: z.string().nullable(),
    killed: z.boolean(),
    conversation_id: z.string().nullable(),
    dsh_session_id: z.string().optional(),
  })
  .transform((value): SwarmMemberView => {
    return {
      name: value.name,
      role: value.role,
      state: value.state,
      status: value.status,
      paused: value.paused,
      finished: value.finished,
      parked_on: value.parked_on,
      read: value.read,
      last_post: value.last_post,
      model: value.model,
      channels: value.channels,
      home_channel: value.home_channel,
      workspace: value.workspace,
      fork_of: value.fork_of,
      killed: value.killed,
      conversation_id: value.conversation_id,
      ...(value.dsh_session_id !== undefined ? { dsh_session_id: value.dsh_session_id } : {}),
    }
  })

const ChannelInfoSchema = z
  .object({
    name: z.string(),
    topic: z.string(),
    created_by: z.string(),
    archived: z.boolean(),
    default: z.boolean(),
    subscribers: z.array(z.string()).optional(),
  })
  .transform((value): SwarmChannelInfo => {
    return {
      name: value.name,
      topic: value.topic,
      created_by: value.created_by,
      archived: value.archived,
      default: value.default,
      ...(value.subscribers !== undefined ? { subscribers: value.subscribers } : {}),
    }
  })

const LatestPostSummarySchema: z.ZodType<SwarmLatestPostSummary> = z.object({
  seq: z.number(),
  agent: z.string(),
  channel: z.string(),
  time: z.string(),
  preview: z.string(),
})

const SwarmProjectionSnapshotSchema: z.ZodType<SwarmProjectionSnapshot> = z
  .object({
    swarmId: z.string(),
    title: z.string(),
    head: z.number(),
    finished: z.boolean(),
    counts: z.object({
      members: z.number(),
      live: z.number(),
      waiting: z.number(),
      working: z.number(),
      killed: z.number(),
    }),
    members: z.array(MemberViewSchema),
    channels: z.array(ChannelInfoSchema),
    latest_post: LatestPostSummarySchema.nullable().optional(),
  })
  .transform((value): SwarmProjectionSnapshot => ({
    swarmId: value.swarmId,
    title: value.title,
    head: value.head,
    finished: value.finished,
    counts: value.counts,
    members: value.members,
    channels: value.channels,
    ...(value.latest_post !== undefined ? { latest_post: value.latest_post } : {}),
  }))

const NullableSwarmProjectionSchema: z.ZodType<SwarmProjectionSnapshot | null> =
  SwarmProjectionSnapshotSchema.nullable()

export function registerSwarmProjection(ctx: Context): () => void {
  const fiber = ctx.inject(['sessionProjections'], (scope) => {
    const registration = scope.sessionProjections.register<
      'agySwarm',
      SwarmProjectionSnapshot | null
    >({
      key: 'agySwarm',
      stateVersion: 1,
      stateSchema: NullableSwarmProjectionSchema,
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
        viewSchema: NullableSwarmProjectionSchema,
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
