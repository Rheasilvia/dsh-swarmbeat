import type { Board } from '@host/board'
import { errorMessage } from '@host/platform'
import {
  buildModelSwitchNotice,
  canSwitchMemberModel,
  deriveMemberState,
  getRoleCapabilities,
  isCoordinatorMember,
  matchGroupMembers,
  memberWorkspacesOf,
  type SwarmMemberRecord,
  type WorkspaceDescriptor,
} from '@shared'
import { assessHandoff, type WorkspaceManager } from '@host/workspace'
import type { SwarmAgentAdapter } from '../adapter.ts'
import type { MemberControl, MemberRemoval } from '../members/control.ts'
import type { SwarmChannelArgs, SwarmModelArgs } from './schemas.ts'
import { expandKillMemberTargets } from '../helpers.ts'
import { assertNoWorkspaceReferences } from '../members/workspaces.ts'
import { resolveRequestedModel } from '../members/models.ts'
import type {
  SwarmChannelActionResult,
  SwarmKillToolOutcome,
  SwarmModelSwitchResultItem,
} from './outcomes.ts'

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

function assertReleasable(
  board: Board,
  target: SwarmMemberRecord,
  workspace: WorkspaceDescriptor,
): void {
  const current = board.member(target.name)
  if (
    board.isClosed ||
    board.finished ||
    !current?.killed ||
    current.dsh_session_id !== target.dsh_session_id ||
    current.conversation_id !== target.conversation_id ||
    !memberWorkspacesOf(current).includes(workspace)
  ) {
    throw new Error('Workspace or writer changed during release')
  }
  const obligations = board.tasks.hasOpenObligationsForMember(target.name)
  if (obligations.ownedTasks.length || obligations.pendingReviews.length)
    throw new Error('Member has unresolved tasks or reviews')
  assertNoWorkspaceReferences(board, workspace, current)
}

export async function executeKillMembers(
  deps: {
    readonly board: Board
    readonly workspaces: WorkspaceManager
    readonly adapter: SwarmAgentAdapter
    readonly memberControl: MemberControl
    readonly onMemberRemoved: (name: string) => void
  },
  actor: SwarmMemberRecord,
  input: MemberRemoval,
): Promise<Omit<SwarmKillToolOutcome, 'open_board'>> {
  const { board, adapter, workspaces } = deps
  const targets = expandKillMemberTargets(board, input.name).map((name) => {
    const target = board.member(name)
    if (!target) throw new Error(`no swarm member named ${JSON.stringify(name)}`)
    if (!getRoleCapabilities(target).canBeKilled)
      throw new Error('the coordinator cannot be killed')
    requireMemberControl(actor, target, {
      allowSelf: false,
      errorMessage: `only the coordinator or the member that added @${target.name} can kill it`,
    })
    return target
  })
  if (targets.length === 0) throw new Error(`no swarm member named ${JSON.stringify(input.name)}`)
  const live = targets.filter((member) => !member.killed)
  if (live.length) deps.memberControl.removalGuard('kill')(live)
  const killed = live.map(({ name }) => {
    const member = board.transitionMember(name, { type: 'kill' })
    deps.onMemberRemoved(name)
    return { ...member }
  })
  const retained: SwarmKillToolOutcome['retained'][number][] = []
  const stopFailed: SwarmKillToolOutcome['stop_failed'][number][] = []
  const stopped = await Promise.all(
    killed.map(async (target) => {
      try {
        await adapter.stopMember(target)
        return { target, failure: null }
      } catch (error) {
        return { target, failure: 'Stop failed: ' + errorMessage(error) }
      }
    }),
  )
  for (const { target, failure } of stopped) {
    if (failure) stopFailed.push({ member: target.name, reason: failure })
    for (const ws of memberWorkspacesOf(target)) {
      if (ws.kind === 'inherit') continue
      try {
        if (failure) throw new Error(failure)
        const confirmStopped = async () => {
          if (!(await adapter.isMemberStopped?.(target)))
            throw new Error('Cannot confirm writer stopped')
        }
        await confirmStopped()
        assertReleasable(board, target, ws)
        const recheck = await assessHandoff(workspaces, ws)
        await workspaces.remove(ws, async () => {
          await confirmStopped()
          await recheck()
          assertReleasable(board, target, ws)
        })
      } catch (error) {
        retained.push({ member: target.name, path: ws.path, reason: errorMessage(error) })
      }
    }
    board.refreshStageReleaseState()
    await board.postSystem(`${target.name} killed by ${actor.name}. The name cannot be reused.`)
  }
  return {
    ok: true,
    killed: killed.map((member) => member.name),
    retained,
    stop_failed: stopFailed,
  }
}

function resolveModelTargets(
  board: Board,
  actor: SwarmMemberRecord,
  rawName: string | undefined,
): readonly SwarmMemberRecord[] {
  const trimmed = rawName?.trim() ?? ''
  if (trimmed.length === 0) return [actor]
  if (trimmed.toLowerCase() === 'all') {
    return board
      .allMembers()
      .filter(
        (member) =>
          !member.killed &&
          !isCoordinatorMember(member) &&
          member.name !== actor.name &&
          canSwitchMemberModel(actor, member),
      )
  }
  const stripped = trimmed.startsWith('@') ? trimmed.slice(1) : trimmed
  const exact = board.member(stripped)
  if (exact !== null) return [exact]
  const group = matchGroupMembers(stripped, board.memberNames())
  if (group.length > 0) return group.map((name) => board.member(name)!)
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
  const targetNames = resolveModelTargets(deps.board, actor, input.name).map((t) => t.name)
  if (targetNames.includes(actor.name) && input.model === undefined) {
    throw new Error('model is required when switching your own model')
  }
  const assertSwitchable = (targetName: string): SwarmMemberRecord => {
    const freshActor = deps.board.member(actor.name)
    if (freshActor === null || freshActor.killed || freshActor.retired === true) {
      throw new Error(`no active swarm member named ${JSON.stringify(actor.name)}`)
    }
    const target = deps.board.member(targetName)
    if (target === null || target.killed) {
      throw new Error(
        `${JSON.stringify(targetName)} was killed and cannot be revived; add a new worker instead`,
      )
    }
    const isSelf = target.name === freshActor.name
    if (!canSwitchMemberModel(freshActor, target)) {
      throw new Error(
        `you cannot switch @${target.name}; you may switch only the workers you added`,
      )
    }
    if (target.manual_pause)
      throw new Error('Resume @' + target.name + ' explicitly before switching its model.')
    const state = deriveMemberState(target)
    if (!isSelf && state === 'stopped') {
      throw new Error(
        `@${target.name} is stopped. Wake via post_message to:["@${target.name}"]. Switch the model when waiting.`,
      )
    }
    if (!isSelf && state === 'working') {
      throw new Error(
        `worker ${JSON.stringify(target.name)} is mid-turn; switch its model once status shows it waiting`,
      )
    }
    return target
  }

  const initialTargets = targetNames.map(assertSwitchable)
  const selection = await resolveRequestedModel(
    deps.adapter,
    actor,
    input,
    initialTargets.some(isCoordinatorMember),
  )
  const nextModel = selection.model
  const prepared = []
  for (const targetName of targetNames) {
    const target = assertSwitchable(targetName)
    const isSelf = target.name === actor.name
    const notice = buildModelSwitchNotice({
      actor: actor.name,
      model: nextModel,
      isSelf,
      targetRole: target.role,
    })
    const change = await deps.adapter.prepareModelSwitch(target, selection, notice, { isSelf })
    prepared.push({ targetName: target.name, isSelf, change })
  }
  targetNames.forEach(assertSwitchable)
  const results: SwarmModelSwitchResultItem[] = []
  for (const { targetName, isSelf, change } of prepared) {
    change.select()
    const updated = deps.board.transitionMember(targetName, {
      type: 'switch_model',
      model: nextModel,
      isSelf,
      head: deps.board.head,
    })
    change.notify()
    results.push({
      name: updated.name,
      model: nextModel,
      conversation_id: updated.conversation_id,
    })
  }

  return {
    ok: true,
    name: results.length === 1 ? results[0]!.name : input.name?.trim() || actor.name,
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

export { executeBoardPost, executeReadBoard } from './posting.ts'
