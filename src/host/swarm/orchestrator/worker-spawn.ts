import { join } from 'node:path'
import type { AppendPostResult, AddMemberInput, Board } from '@host/board'
import {
  buildForkNotice,
  buildForkPreamble,
  deriveForkSourceState,
  getRoleCapabilities,
  isMonitorMember,
  isNarratorMember,
  type SwarmMemberRecord,
  type WorkspaceDescriptor,
} from '@shared'
import { assembleSystemPrompt, type PromptCapabilities } from '@shared/prompts'
import type { WorkspaceManager } from '@host/workspace'
import type {
  CreatedMemberBinding,
  ForkSourceSpec,
  SwarmAgentAdapter,
  SwarmTurnDelivery,
} from '../adapter.ts'
import type { SwarmAddArgs } from './command-schemas.ts'
import {
  createAddFailure,
  preflightAddWorkers,
  SwarmAddCodedError,
  type ValidatedAddPlan,
} from './add-preflight.ts'
import { resolveMemberRole } from './helpers.ts'

export interface WorkerSpawnDeps {
  readonly board: Board
  readonly workspaces: WorkspaceManager
  readonly adapter: SwarmAgentAdapter
  readonly maxLiveWorkers: number
  readonly reservedWorkerNames: Set<string>
  readonly missedMentions: Map<string, Set<number>>
  readonly artifactDir: string
  readonly isClosed: () => boolean
  readonly startMonitorTimer: (name: string) => void
  readonly promptCapabilities?: Partial<PromptCapabilities>
}

async function cleanupFailedMemberSpawn(
  deps: WorkerSpawnDeps,
  memberName: string,
  workspace: WorkspaceDescriptor | null,
  created: boolean,
  start: number,
  attemptedBrief: number | undefined,
): Promise<void> {
  if (deps.adapter.cleanupFailedMember !== undefined) {
    await Promise.resolve(deps.adapter.cleanupFailedMember(memberName)).catch(() => undefined)
  } else if (created) {
    const failedMember = deps.board.member(memberName)
    if (failedMember !== null) {
      await Promise.resolve(deps.adapter.stopMember(failedMember)).catch(() => undefined)
    }
  }
  const failed = deps.board.member(memberName)
  if (failed && !failed.killed && deps.board.head > start) {
    const pending = deps.missedMentions.get(memberName) ?? new Set<number>()
    for (const msg of deps.board.visibleTo(failed)) {
      if (
        msg.seq > start &&
        msg.seq !== attemptedBrief &&
        deps.board.concerns(failed, msg, { mentionsOnly: true })
      ) {
        pending.add(msg.seq)
      }
    }
    if (pending.size) deps.missedMentions.set(memberName, pending)
  }
  deps.board.removePendingMember(memberName)
  deps.workspaces.remove(workspace)
}

function maybeMarkCoordinatorUnlockPending(board: Board, adderName: string): boolean {
  const latestAdder = board.member(adderName)
  if (
    latestAdder !== null &&
    getRoleCapabilities(latestAdder).requiresBoardToolUnlock &&
    !latestAdder.boardToolsUnlocked
  ) {
    board.transitionMember(latestAdder.name, { type: 'mark_unlock_pending' })
    return true
  }
  return false
}

function buildRuntimeAddFailure(
  error: unknown,
  started: readonly string[],
  failedName: string,
  unattempted: readonly string[],
): Readonly<Record<string, unknown>> {
  const reason = error instanceof Error ? error.message : String(error)
  if (
    started.length === 0 &&
    error instanceof SwarmAddCodedError &&
    error.code !== 'partial_failure'
  ) {
    return createAddFailure(error.code, reason)
  }
  return {
    ok: false,
    code: 'partial_failure',
    reason,
    started,
    failed: [failedName],
    unattempted,
  }
}

function currentForkSource(
  deps: WorkerSpawnDeps,
  plan: ValidatedAddPlan,
  target: string,
): ForkSourceSpec | null {
  const { forkSource, forkSnapshot } = plan
  if (forkSource === null) return null
  const source = deps.board.member(forkSource.name) ?? forkSource
  const sourceState = deriveForkSourceState(source)
  return {
    name: source.name,
    conversationId: forkSource.conversation_id,
    ...(forkSource.dsh_session_id !== undefined ? { dshSessionId: forkSource.dsh_session_id } : {}),
    ...(forkSnapshot !== null ? { snapshot: forkSnapshot } : {}),
    sourceState,
    forkNotice: buildForkNotice({
      sourceConversationId: forkSource.conversation_id ?? source.name,
      oldArtifactDir: join(deps.artifactDir, source.name),
      newArtifactDir: join(deps.artifactDir, target),
    }),
    forkPreamble: buildForkPreamble({ target, source: source.name, sourceState }),
  }
}

function requireDispatchTarget(deps: WorkerSpawnDeps, name: string): SwarmMemberRecord {
  const target = deps.board.member(name)
  if (deps.isClosed() || deps.board.finished || target === null || target.killed) {
    throw new Error(`cannot dispatch an assignment to inactive member @${name}`)
  }
  return target
}

function initialAssignment(
  deps: WorkerSpawnDeps,
  target: string,
  posted: AppendPostResult,
  brief: string,
  fork: ForkSourceSpec | null,
): SwarmTurnDelivery {
  const member = requireDispatchTarget(deps, target)
  const pending = deps.missedMentions.get(target)
  const updates =
    pending || posted.seq > member.last_read_seq + 1
      ? deps.board
          .visibleTo(member)
          .filter(
            (msg) =>
              (msg.seq > member.last_read_seq || pending?.has(msg.seq)) && msg.seq < posted.seq,
          )
      : []
  const messages = [...updates, posted.message]
  const assignment =
    fork === null ? brief : [fork.forkNotice, fork.forkPreamble, posted.message.text].join('\n\n')
  const notes = updates.map(
    (msg) => `[board] #${String(msg.seq)} @${msg.agent} in #${msg.channel}: ${msg.text}`,
  )
  return {
    kind: 'assignment',
    reason: 'assignment',
    text: [assignment, ...notes].join('\n\n'),
    messages,
    triggerSeq: posted.seq,
    seqs: messages.map((msg) => msg.seq),
    briefSeq: posted.seq,
  }
}

export async function executeAddWorkers(
  deps: WorkerSpawnDeps,
  adder: SwarmMemberRecord,
  args: SwarmAddArgs,
): Promise<Readonly<Record<string, unknown>>> {
  const preflight = await preflightAddWorkers(deps, adder, args)
  if (!preflight.ok) {
    return preflight
  }
  const { requests, homeChannel, effectiveChannels, model, forkSource } = preflight.plan
  try {
    const added: Array<Readonly<Record<string, unknown>>> = []
    const startedNames: string[] = []

    for (let index = 0; index < requests.length; index += 1) {
      const request = requests[index]!
      const role = resolveMemberRole(request.name)
      const narrator = isNarratorMember({ name: request.name, role })
      const briefText = `@${request.name} ${request.brief}`

      let workspace: WorkspaceDescriptor | null = null
      let created = false
      let binding: CreatedMemberBinding
      const start = deps.board.head
      let attemptedBrief: number | undefined
      let posted: AppendPostResult
      try {
        workspace = deps.workspaces.create({
          memberName: request.name,
          kind: args.workspace,
        })
        const assembled = assembleSystemPrompt({
          role,
          name: request.name,
          capabilities: deps.promptCapabilities,
          workspace,
          overviewFile: narrator ? deps.board.viewFile : undefined,
        })
        const pendingInput: AddMemberInput = {
          name: request.name,
          role,
          conversation_id: null,
          model,
          desired_model: model,
          applied_model: model,
          status: 'starting',
          phase: 'starting',
          wake_mode: 'working',
          wait_since: deps.board.head,
          last_read_seq: deps.board.head,
          channels: effectiveChannels,
          added_by: adder.name,
          workspace,
          fork_of: forkSource !== null ? forkSource.name : null,
          boardToolsUnlocked: true,
        }
        deps.board.addMember(pendingInput)

        let briefPost: Promise<AppendPostResult> | undefined
        const appendBrief = (): Promise<AppendPostResult> => {
          requireDispatchTarget(deps, request.name)
          return (briefPost ??= deps.board
            .append({
              agent: adder.name,
              text: briefText,
              channel: homeChannel,
            })
            .then((entry) => {
              attemptedBrief = entry.seq
              return entry
            }))
        }
        binding = await deps.adapter.createMember({
          name: request.name,
          role,
          model,
          brief: request.brief,
          beforeActivate: async () =>
            initialAssignment(deps, request.name, await appendBrief(), briefText, null).text,
          systemPrompt: assembled.fullText,
          promptSections: assembled.sections,
          workspace,
          addedBy: adder.name,
          forkFrom: currentForkSource(deps, preflight.plan, request.name),
        })
        created = true

        const member = deps.board.updateMemberMetadata(request.name, {
          conversation_id: binding.conversationId,
          ...(binding.dshSubagentName !== undefined
            ? { dsh_subagent_name: binding.dshSubagentName }
            : {}),
          ...(binding.dshSessionId !== undefined ? { dsh_session_id: binding.dshSessionId } : {}),
        })

        posted = await appendBrief()
        const assignment = initialAssignment(
          deps,
          request.name,
          posted,
          request.brief,
          currentForkSource(deps, preflight.plan, request.name),
        )
        await deps.adapter.deliverTurn(member, assignment)
        deps.board.markRead(request.name, posted.seq)
        deps.board.transitionMember(request.name, {
          type: 'complete_assignment',
          briefSeq: posted.seq,
        })
        deps.missedMentions.delete(request.name)
      } catch (error) {
        await cleanupFailedMemberSpawn(
          deps,
          request.name,
          workspace,
          created,
          start,
          attemptedBrief,
        )
        if (startedNames.length > 0) {
          maybeMarkCoordinatorUnlockPending(deps.board, adder.name)
        }
        return buildRuntimeAddFailure(
          error,
          startedNames,
          request.name,
          requests.slice(index + 1).map((entry) => entry.name),
        )
      }
      if (isMonitorMember({ name: request.name, role })) {
        deps.startMonitorTimer(request.name)
      }

      startedNames.push(request.name)
      added.push({
        name: request.name,
        conversation_id: binding.conversationId,
        fork_of: forkSource !== null ? forkSource.name : null,
        brief_seq: posted.seq,
        workspace,
      })
    }

    const unlockPendingNote = maybeMarkCoordinatorUnlockPending(deps.board, adder.name)

    const firstName = typeof added[0]?.['name'] === 'string' ? added[0]['name'] : ''
    const baseNote =
      added.length > 1 ? `Added ${String(added.length)} workers.` : `Added ${firstName}.`
    return {
      ok: true,
      members: added,
      note: unlockPendingNote
        ? `${baseNote} Board tools (read_board, post_message, swarm_wait) are not available until your next turn: stop calling tools and end this turn with a brief reply to the user—workers must @coordinator to wake you.`
        : baseNote,
    }
  } finally {
    for (const request of requests) {
      deps.reservedWorkerNames.delete(request.name)
    }
  }
}
