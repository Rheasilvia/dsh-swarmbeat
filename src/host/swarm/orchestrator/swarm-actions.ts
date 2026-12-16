import type { z } from 'zod'
import type { Board } from '@host/board'
import {
  buildModelSwitchNotice,
  getRoleCapabilities,
  parseMentions,
  type SwarmMemberRecord,
} from '@shared'
import type { WakeEngine } from '@host/wake'
import type { WorkspaceManager } from '@host/workspace'
import type { SwarmAgentAdapter } from '../adapter.ts'
import type {
  PostMessageArgsSchema,
  SwarmChannelArgs,
  SwarmKillArgs,
  SwarmModelArgs,
} from './command-schemas.ts'
import {
  expandKillMemberTargets,
  resolveRequestedModel,
  shouldWarnUnaddressedPost,
} from './helpers.ts'
import type { SwarmLifecycle } from './lifecycle.ts'
import type { SwarmChannelActionResult } from './tool-outcomes.ts'

export function requireMemberControl(
  actor: SwarmMemberRecord,
  target: SwarmMemberRecord,
  options: { readonly allowSelf: boolean; readonly errorMessage: string },
): void {
  if (actor.role === 'coordinator') return
  if (options.allowSelf && target.name === actor.name) return
  if (target.added_by === actor.name) return
  throw new Error(options.errorMessage)
}

export async function executeKillMembers(
  deps: {
    readonly board: Board
    readonly workspaces: WorkspaceManager
    readonly adapter: SwarmAgentAdapter
    readonly stopMonitorTimer: (name: string) => void
  },
  actor: SwarmMemberRecord,
  input: SwarmKillArgs,
): Promise<{ readonly ok: true; readonly killed: readonly string[] }> {
  const targets = expandKillMemberTargets(deps.board, input.name)
  if (targets.length === 0) {
    throw new Error(`no swarm member named ${JSON.stringify(input.name)}`)
  }
  const killed: string[] = []
  for (const targetName of targets) {
    const target = deps.board.member(targetName)
    if (target === null) {
      throw new Error(`no swarm member named ${JSON.stringify(targetName)}`)
    }
    if (!getRoleCapabilities(target).canBeKilled) {
      throw new Error('the coordinator cannot be killed')
    }
    requireMemberControl(actor, target, {
      allowSelf: false,
      errorMessage: `only the coordinator or the member that added @${target.name} can kill it`,
    })
    if (target.killed) continue
    const updated = deps.board.transitionMember(target.name, { type: 'kill' })
    deps.stopMonitorTimer(target.name)
    await deps.adapter.stopMember(updated)
    const ownedWorkspaces =
      target.workspaces !== undefined && target.workspaces.length > 0
        ? target.workspaces
        : target.workspace !== null
          ? [target.workspace]
          : []
    for (const ws of ownedWorkspaces) {
      deps.workspaces.remove(ws)
    }
    killed.push(target.name)
    await deps.board.postSystem(
      `${target.name} killed by ${actor.name}. The name cannot be reused.`,
    )
  }
  return { ok: true, killed }
}

export async function executeSwitchModel(
  deps: {
    readonly board: Board
    readonly adapter: SwarmAgentAdapter
  },
  actor: SwarmMemberRecord,
  input: SwarmModelArgs,
): Promise<{
  readonly ok: true
  readonly name: string
  readonly model: string
  readonly conversation_id: string | null
}> {
  let rawName = input.name ?? actor.name
  if (rawName.startsWith('@')) rawName = rawName.slice(1)
  const target = deps.board.member(rawName)
  if (target === null) {
    throw new Error(`no swarm member named ${JSON.stringify(rawName)}`)
  }
  if (target.killed) {
    throw new Error(`member ${JSON.stringify(rawName)} has been killed`)
  }
  requireMemberControl(actor, target, {
    allowSelf: true,
    errorMessage: 'a worker can switch only its own model and the models of workers it added',
  })
  if (target.name !== actor.name && target.status === 'working') {
    throw new Error(
      `@${target.name} is working; wait for its turn to stop before switching its model`,
    )
  }
  if (target.name === actor.name && input.model === undefined) {
    throw new Error('model is required when switching your own model')
  }

  const availableModels = await deps.adapter.listModels()
  const nextModel = resolveRequestedModel(input.model, actor.model, availableModels)
  const wasPaused = target.paused
  const isSelf = target.name === actor.name
  const updated = deps.board.transitionMember(target.name, {
    type: 'switch_model',
    model: nextModel,
    isSelf,
    head: deps.board.head,
  })
  const notice = buildModelSwitchNotice({
    actor: actor.name,
    model: nextModel,
    isSelf,
  })
  await deps.adapter.switchModel(updated, nextModel, notice)
  await deps.board.postSystem(
    `Model switched: @${target.name} -> ${nextModel}${wasPaused ? ' (resuming from quota pause)' : ''}.`,
  )
  return {
    ok: true,
    name: target.name,
    model: nextModel,
    conversation_id: target.conversation_id,
  }
}

export async function executeChannelAction(
  board: Board,
  actor: SwarmMemberRecord,
  input: SwarmChannelArgs,
): Promise<SwarmChannelActionResult> {
  switch (input.op) {
    case 'list':
      return { ok: true, channels: board.listChannels() }
    case 'create': {
      const ch = await board.createChannel({
        name: input.channel,
        topic: input.topic,
        by: actor.name,
      })
      return { ok: true, channel: ch }
    }
    case 'archive': {
      const ch = await board.archiveChannel({
        name: input.channel,
        by: actor.name,
      })
      return { ok: true, archived: ch.name }
    }
    case 'subscribe':
    case 'unsubscribe': {
      const targetName = input.name ?? actor.name
      const targetMember = board.member(targetName)
      if (targetMember === null) {
        throw new Error(
          `invalid argument: not a member of this swarm: ${JSON.stringify(targetName)}`,
        )
      }
      requireMemberControl(actor, targetMember, {
        allowSelf: true,
        errorMessage: 'a worker can move only itself and its own helpers between channels',
      })
      const updated =
        input.op === 'subscribe'
          ? await board.subscribe({
              name: targetName,
              channel: input.channel,
              by: actor.name,
            })
          : await board.unsubscribe({
              name: targetName,
              channel: input.channel,
              by: actor.name,
            })
      return {
        ok: true,
        name: updated.name,
        channels: updated.channels,
      }
    }
  }
}

export async function executeBoardPost(
  deps: {
    readonly board: Board
    readonly wake: WakeEngine
    readonly lifecycle: SwarmLifecycle
    readonly hasPendingAdds: () => boolean
  },
  actor: SwarmMemberRecord,
  input: z.infer<typeof PostMessageArgsSchema>,
): Promise<{
  readonly ok: true
  readonly seq: number
  readonly warnings: readonly string[]
  readonly head: number
}> {
  const isCoordinatorLeadingDone = actor.role === 'coordinator' && /^\s*\[done\]/.test(input.text)
  const hasMention =
    isCoordinatorLeadingDone &&
    parseMentions(input.text, {
      roster: deps.board.memberNames(),
      channels: deps.board.listChannels().map((ch) => ch.name),
      acceptUnknownChannels: true,
    }).ordered.length > 0
  if (isCoordinatorLeadingDone && !hasMention) {
    const posted = await deps.lifecycle.finishFromCoordinatorPost(actor, {
      hasPendingAdds: deps.hasPendingAdds(),
      postMessage: () =>
        deps.board.append({
          agent: actor.name,
          text: input.text,
          channel: input.channel ?? null,
        }),
    })
    return {
      ok: true,
      seq: posted.seq,
      warnings: [...posted.warnings],
      head: deps.board.head,
    }
  }
  const posted = await deps.board.append({
    agent: actor.name,
    text: input.text,
    channel: input.channel ?? null,
  })
  const warnings = [...posted.warnings]
  if (isCoordinatorLeadingDone) {
    warnings.push(
      '[done] line was not treated as completion because it contains a mention or channel mention; remove @ mentions to finish the swarm',
    )
  }
  if (shouldWarnUnaddressedPost(deps.board, actor, input.text)) {
    warnings.push(
      'No member was @mentioned; @coordinator is parked in mentions mode and will not wake from this post. Post a follow-up mentioning @coordinator (or the next @peer) if someone should act now.',
    )
  }
  const current = deps.board.member(actor.name) ?? actor
  if (current.last_read_seq < posted.seq) {
    const firstUnread = deps.wake.unreadMentions(current).find((msg) => msg.seq < posted.seq)
    if (firstUnread !== undefined) {
      warnings.push(
        `Unread #${String(firstUnread.seq)} calls on you. Call read_board with since=${String(current.last_read_seq)} and no filters to catch up.`,
      )
    }
  }
  return {
    ok: true,
    seq: posted.seq,
    warnings,
    head: deps.board.head,
  }
}
