import type { Board } from '@host/board'
import { buildModelSwitchNotice, getRoleCapabilities, type SwarmMemberRecord } from '@shared'
import type { PromptCapabilities } from '@shared/prompts'
import type { WakeEngine } from '@host/wake'
import type { WorkspaceManager } from '@host/workspace'
import type { SwarmAgentAdapter } from '../adapter.ts'
import type { SwarmChannelArgs, SwarmKillArgs, SwarmModelArgs } from './command-schemas.ts'
import { expandKillMemberTargets, resolveRequestedModel } from './helpers.ts'
import type { SwarmLifecycle } from './lifecycle.ts'

export interface CommandRuntime {
  readonly board: Board
  readonly wake: WakeEngine
  readonly workspaces: WorkspaceManager
  readonly adapter: SwarmAgentAdapter
  readonly lifecycle: SwarmLifecycle
  readonly maxLiveWorkers: number
  finishPending: boolean
  pendingAdds: number
  readonly reservedWorkerNames: Set<string>
  readonly missedMentions: Map<string, Set<number>>
  readonly artifactDir: string
  readonly openBoard: () => string
  readonly isClosed: () => boolean
  readonly startMonitorTimer: (name: string) => void
  readonly stopMonitorTimer: (name: string) => void
  readonly emitStateChanged: () => void
  readonly promptCapabilities: PromptCapabilities
}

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
  runtime: CommandRuntime,
  actor: SwarmMemberRecord,
  input: SwarmKillArgs,
): Promise<Readonly<Record<string, unknown>>> {
  const targets = expandKillMemberTargets(runtime.board, input.name)
  if (targets.length === 0) {
    throw new Error(`no swarm member named ${JSON.stringify(input.name)}`)
  }
  const killed: string[] = []
  for (const targetName of targets) {
    const target = runtime.board.member(targetName)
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
    const updated = runtime.board.transitionMember(target.name, { type: 'kill' })
    runtime.stopMonitorTimer(target.name)
    await runtime.adapter.stopMember(updated)
    runtime.workspaces.remove(target.workspace)
    killed.push(target.name)
    await runtime.board.postSystem(
      `${target.name} killed by ${actor.name}. The name cannot be reused.`,
    )
  }
  return { ok: true, killed }
}

export async function executeSwitchModel(
  runtime: CommandRuntime,
  actor: SwarmMemberRecord,
  input: SwarmModelArgs,
): Promise<Readonly<Record<string, unknown>>> {
  let rawName = input.name ?? actor.name
  if (rawName.startsWith('@')) rawName = rawName.slice(1)
  const target = runtime.board.member(rawName)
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

  const availableModels = await runtime.adapter.listModels()
  const nextModel = resolveRequestedModel(input.model, actor.model, availableModels)
  const wasPaused = target.paused
  const isSelf = target.name === actor.name
  const updated = runtime.board.transitionMember(target.name, {
    type: 'switch_model',
    model: nextModel,
    isSelf,
    head: runtime.board.head,
  })
  const notice = buildModelSwitchNotice({
    actor: actor.name,
    model: nextModel,
    isSelf,
  })
  await runtime.adapter.switchModel(updated, nextModel, notice)
  await runtime.board.postSystem(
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
  runtime: CommandRuntime,
  actor: SwarmMemberRecord,
  input: SwarmChannelArgs,
): Promise<Readonly<Record<string, unknown>>> {
  switch (input.op) {
    case 'list':
      return { ok: true, channels: runtime.board.listChannels() }
    case 'create': {
      const ch = await runtime.board.createChannel({
        name: input.channel,
        topic: input.topic,
        by: actor.name,
      })
      runtime.emitStateChanged()
      return { ok: true, channel: ch }
    }
    case 'archive': {
      const ch = await runtime.board.archiveChannel({
        name: input.channel,
        by: actor.name,
      })
      runtime.emitStateChanged()
      return { ok: true, archived: ch.name }
    }
    case 'subscribe':
    case 'unsubscribe': {
      const targetName = input.name ?? actor.name
      const targetMember = runtime.board.member(targetName)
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
          ? await runtime.board.subscribe({
              name: targetName,
              channel: input.channel,
              by: actor.name,
            })
          : await runtime.board.unsubscribe({
              name: targetName,
              channel: input.channel,
              by: actor.name,
            })
      runtime.emitStateChanged()
      return {
        ok: true,
        name: updated.name,
        channels: updated.channels,
      }
    }
  }
}
