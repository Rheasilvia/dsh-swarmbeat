import type { Board } from '@host/board'
import {
  buildModelSwitchNotice,
  canSwitchMemberModel,
  deriveMemberState,
  getRoleCapabilities,
  matchGroupMembers,
  memberWorkspacesOf,
  type SwarmMemberRecord,
} from '@shared'
import type { WorkspaceManager } from '@host/workspace'
import type { SwarmAgentAdapter } from '../adapter.ts'
import type { SwarmChannelArgs, SwarmKillArgs, SwarmModelArgs } from './command-schemas.ts'
import { expandKillMemberTargets, resolveRequestedModel } from './helpers.ts'
import type { SwarmChannelActionResult, SwarmModelSwitchResultItem } from './tool-outcomes.ts'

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
    for (const ws of memberWorkspacesOf(target)) {
      await deps.workspaces.remove(ws)
    }
    deps.board.refreshStageReleaseState()
    killed.push(target.name)
    await deps.board.postSystem(
      `${target.name} killed by ${actor.name}. The name cannot be reused.`,
    )
  }
  return { ok: true, killed }
}

function resolveModelTargets(
  board: Board,
  actor: SwarmMemberRecord,
  rawName: string | undefined,
): readonly string[] {
  const trimmed = rawName?.trim() ?? ''
  if (trimmed.length === 0) return [actor.name]
  if (trimmed.toLowerCase() === 'all') {
    return board
      .allMembers()
      .filter(
        (member) =>
          !member.killed &&
          member.name !== 'coordinator' &&
          member.name !== actor.name &&
          canSwitchMemberModel(actor, member),
      )
      .map((member) => member.name)
  }
  const stripped = trimmed.startsWith('@') ? trimmed.slice(1) : trimmed
  const exact = board.member(stripped)
  if (exact !== null) return [exact.name]
  const group = matchGroupMembers(stripped, board.memberNames())
  if (group.length > 0) return group
  throw new Error(`no swarm member named ${JSON.stringify(stripped)}`)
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
  readonly targets: readonly string[]
  readonly results: readonly SwarmModelSwitchResultItem[]
  readonly conversation_id: string | null
}> {
  const targetNames = resolveModelTargets(deps.board, actor, input.name)
  const targets: SwarmMemberRecord[] = []
  for (const targetName of targetNames) {
    const target = deps.board.member(targetName)
    if (target === null) {
      throw new Error(`no swarm member named ${JSON.stringify(targetName)}`)
    }
    targets.push(target)
  }
  if (targets.some((target) => target.name === actor.name) && input.model === undefined) {
    throw new Error('model is required when switching your own model')
  }
  const availableModels = await deps.adapter.listModels()
  const nextModel = resolveRequestedModel(input.model, actor.model, availableModels)

  for (const target of targets) {
    if (target.killed) {
      throw new Error(
        `${JSON.stringify(target.name)} was killed and cannot be revived; add a new worker instead`,
      )
    }
    const isSelf = target.name === actor.name
    if (!canSwitchMemberModel(actor, target)) {
      throw new Error(
        `you cannot switch @${target.name}; you may switch only the workers you added`,
      )
    }
    if (target.manual_pause)
      throw new Error('Resume @' + target.name + ' explicitly before switching its model.')
    const state = deriveMemberState(target)
    if (!isSelf && state === 'stopped') {
      throw new Error(
        `worker ${JSON.stringify(target.name)} is stopped and could not be revived; name it on the board to revive it, then switch its model once status shows it waiting`,
      )
    }
    if (!isSelf && state === 'working') {
      throw new Error(
        `worker ${JSON.stringify(target.name)} is mid-turn; switch its model once status shows it waiting`,
      )
    }
  }

  const results: SwarmModelSwitchResultItem[] = []
  for (const target of targets) {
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
      targetRole: target.role,
    })
    await deps.adapter.switchModel(updated, nextModel, notice, { isSelf })
    results.push({
      name: updated.name,
      model: nextModel,
      conversation_id: updated.conversation_id,
    })
  }

  const rawLabel = input.name?.trim()
  const resolvedLabel =
    results.length === 1
      ? results[0]!.name
      : rawLabel !== undefined && rawLabel.length > 0
        ? rawLabel
        : actor.name
  return {
    ok: true,
    name: resolvedLabel,
    model: nextModel,
    targets: results.map((entry) => entry.name),
    results,
    conversation_id: results[0]?.conversation_id ?? null,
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
      const subArgs = { name: targetName, channel: input.channel, by: actor.name }
      const updated =
        input.op === 'subscribe' ? await board.subscribe(subArgs) : await board.unsubscribe(subArgs)
      return { ok: true, name: updated.name, channels: updated.channels }
    }
  }
}

export { executeBoardPost, executeReadBoard } from './post-actions.ts'
