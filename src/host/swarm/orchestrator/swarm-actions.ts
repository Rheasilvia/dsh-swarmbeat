import type { Board } from '@host/board'
import { buildModelSwitchNotice, getRoleCapabilities, type SwarmMemberRecord } from '@shared'
import type { WorkspaceManager } from '@host/workspace'
import type { SwarmAgentAdapter } from '../adapter.ts'
import type { SwarmChannelArgs, SwarmKillArgs, SwarmModelArgs } from './command-schemas.ts'
import { expandKillMemberTargets, resolveRequestedModel } from './helpers.ts'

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
    deps.workspaces.remove(target.workspace)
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
): Promise<{ readonly ok: true } & Readonly<Record<string, unknown>>> {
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
      if (targetMember !== null) {
        requireMemberControl(actor, targetMember, {
          allowSelf: true,
          errorMessage: 'a worker can move only itself and its own helpers between channels',
        })
      } else if (actor.role !== 'coordinator' && targetName.toLowerCase() !== actor.name) {
        throw new Error('a worker can move only itself and its own helpers between channels')
      }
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
