import { join } from 'node:path'
import type { AppendPostResult, AddMemberInput, Board } from '@host/board'
import {
  buildForkNotice,
  buildForkPreamble,
  isMonitorMember,
  isNarratorMember,
  type SwarmMemberRecord,
  type WorkspaceDescriptor,
} from '@shared'
import { assembleSystemPrompt, type PromptCapabilities } from '@shared/prompts'
import type { WakeLogger } from '@host/wake'
import type { WorkspaceManager } from '@host/workspace'
import type { CreatedMemberBinding, SwarmAgentAdapter, SwarmTurnDelivery } from '../adapter.ts'
import type { SwarmAddArgs } from './command-schemas.ts'
import {
  createAddFailure,
  deriveForkSourceState,
  preflightAddWorkers,
  SwarmAddCodedError,
} from './add-preflight.ts'
import { resolveMemberRole } from './helpers.ts'

export interface WorkerSpawnDeps {
  readonly board: Board
  readonly workspaces: WorkspaceManager
  readonly adapter: SwarmAgentAdapter
  readonly logger: WakeLogger
  readonly maxLiveWorkers: number
  readonly artifactDir: string
  readonly openBoard: () => string
  readonly isClosed: () => boolean
  readonly startMonitorTimer: (name: string) => void
  readonly promptCapabilities?: Partial<PromptCapabilities>
}

async function cleanupFailedMemberSpawn(
  deps: WorkerSpawnDeps,
  memberName: string,
  workspace: WorkspaceDescriptor,
  created: boolean,
): Promise<void> {
  if (deps.adapter.cleanupFailedMember !== undefined) {
    await Promise.resolve(deps.adapter.cleanupFailedMember(memberName)).catch(() => undefined)
  } else if (created) {
    const failedMember = deps.board.member(memberName)
    if (failedMember !== null) {
      await Promise.resolve(deps.adapter.stopMember(failedMember)).catch(() => undefined)
    }
  }
  deps.board.removePendingMember(memberName)
  deps.workspaces.remove(workspace)
}

export async function executeAddWorkers(
  deps: WorkerSpawnDeps,
  adder: SwarmMemberRecord,
  args: SwarmAddArgs,
): Promise<Readonly<Record<string, unknown>>> {
  const preflight = await preflightAddWorkers(
    {
      board: deps.board,
      adapter: deps.adapter,
      maxLiveWorkers: deps.maxLiveWorkers,
    },
    adder,
    args,
  )
  if (!preflight.ok) {
    return preflight
  }
  const { requests, homeChannel, effectiveChannels, model, forkSource, forkSnapshot } =
    preflight.plan
  const added: Array<Readonly<Record<string, unknown>>> = []

  for (const request of requests) {
    const workspace = deps.workspaces.create({
      memberName: request.name,
      kind: args.workspace,
    })
    const role = resolveMemberRole(request.name)
    const narrator = isNarratorMember({ name: request.name, role })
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

    const forkNotice =
      forkSource !== null
        ? buildForkNotice({
            sourceConversationId: forkSource.conversation_id ?? forkSource.name,
            oldArtifactDir: join(deps.artifactDir, forkSource.name),
            newArtifactDir: join(deps.artifactDir, request.name),
          })
        : null
    const forkSourceState =
      forkSource !== null ? (forkSnapshot?.sourceState ?? deriveForkSourceState(forkSource)) : null
    const forkPreamble =
      forkSource !== null && forkSourceState !== null
        ? buildForkPreamble({
            target: request.name,
            source: forkSource.name,
            sourceState: forkSourceState,
          })
        : null

    let binding: CreatedMemberBinding
    try {
      binding = await deps.adapter.createMember({
        name: request.name,
        role,
        model,
        brief: request.brief,
        systemPrompt: assembled.fullText,
        promptSections: assembled.sections,
        workspace,
        addedBy: adder.name,
        forkFrom:
          forkSource !== null && forkNotice !== null && forkPreamble !== null
            ? {
                name: forkSource.name,
                conversationId: forkSource.conversation_id,
                ...(forkSource.dsh_session_id !== undefined
                  ? { dshSessionId: forkSource.dsh_session_id }
                  : {}),
                ...(forkSnapshot !== null
                  ? { snapshot: forkSnapshot, sourceState: forkSnapshot.sourceState }
                  : forkSourceState !== null
                    ? { sourceState: forkSourceState }
                    : {}),
                forkNotice,
                forkPreamble,
              }
            : null,
      })
    } catch (error) {
      await cleanupFailedMemberSpawn(deps, request.name, workspace, false)
      if (error instanceof SwarmAddCodedError) {
        return createAddFailure(error.code, error.message)
      }
      throw error
    }

    const briefText = `@${request.name} ${request.brief}`
    let posted: AppendPostResult
    let updatedMember: SwarmMemberRecord
    try {
      deps.board.updateMemberMetadata(request.name, {
        conversation_id: binding.conversationId,
        ...(binding.dshSubagentName !== undefined
          ? { dsh_subagent_name: binding.dshSubagentName }
          : {}),
        ...(binding.dshSessionId !== undefined ? { dsh_session_id: binding.dshSessionId } : {}),
      })

      posted = await deps.board.append({
        agent: adder.name,
        text: briefText,
        channel: homeChannel,
      })
      deps.board.markRead(request.name, posted.seq)
      updatedMember = deps.board.transitionMember(request.name, {
        type: 'complete_assignment',
        briefSeq: posted.seq,
      })
    } catch (error) {
      await cleanupFailedMemberSpawn(deps, request.name, workspace, true)
      if (error instanceof SwarmAddCodedError) {
        return createAddFailure(error.code, error.message)
      }
      throw error
    }
    if (isMonitorMember({ name: request.name, role })) {
      deps.startMonitorTimer(request.name)
    }

    added.push({
      name: request.name,
      conversation_id: binding.conversationId,
      fork_of: forkSource !== null ? forkSource.name : null,
      brief_seq: posted.seq,
      workspace,
    })

    const assignment: SwarmTurnDelivery = {
      kind: 'assignment',
      reason: 'assignment',
      text:
        forkNotice !== null && forkPreamble !== null
          ? `${forkNotice}\n\n${forkPreamble}\n\n${briefText}`
          : request.brief,
      messages: [posted.message],
      triggerSeq: posted.seq,
      seqs: [posted.seq],
      briefSeq: posted.seq,
    }
    queueMicrotask(() => {
      if (deps.isClosed()) return
      Promise.resolve(deps.adapter.deliverTurn(updatedMember, assignment)).catch(
        (error: unknown) => {
          deps.logger.error(`worker ${request.name} failed: ${String(error)}`)
        },
      )
    })
  }

  let unlockPendingNote = false
  if (adder.role === 'coordinator' && !adder.boardToolsUnlocked) {
    deps.board.transitionMember(adder.name, { type: 'mark_unlock_pending' })
    unlockPendingNote = true
  }

  const firstName = typeof added[0]?.['name'] === 'string' ? added[0]['name'] : ''
  const baseNote =
    added.length > 1 ? `Added ${String(added.length)} workers.` : `Added ${firstName}.`
  return {
    ok: true,
    members: added,
    note: unlockPendingNote
      ? `${baseNote} Board tools unlock on your next turn; end this turn after adding initial workers—workers must @coordinator to wake you.`
      : baseNote,
  }
}
