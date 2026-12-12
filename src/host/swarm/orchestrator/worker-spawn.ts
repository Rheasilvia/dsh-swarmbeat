import { join } from 'node:path'
import type { Board, AddMemberInput } from '@host/board'
import {
  buildForkNotice,
  buildForkPreamble,
  isMonitorMember,
  isNarratorMember,
  type SwarmMemberRecord,
} from '@shared'
import { assembleSystemPrompt, type PromptCapabilities } from '@shared/prompts'
import type { WakeLogger } from '@host/wake'
import type { WorkspaceManager } from '@host/workspace'
import type { CreatedMemberBinding, SwarmAgentAdapter, SwarmTurnDelivery } from '../adapter.ts'
import type { SwarmAddArgs } from './command-schemas.ts'
import {
  buildPlannedRequests,
  resolveForkSourceMember,
  resolveMemberRole,
  resolveRequestedModel,
} from './helpers.ts'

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

export async function executeAddWorkers(
  deps: WorkerSpawnDeps,
  adder: SwarmMemberRecord,
  args: SwarmAddArgs,
): Promise<Readonly<Record<string, unknown>>> {
  const tasks = args.tasks !== undefined && args.tasks.length > 0 ? args.tasks : null
  const n = args.n ?? null
  const baseName = args.name.toLowerCase()
  const requests = buildPlannedRequests(baseName, args.brief, tasks, n)

  const requestedChannels =
    args.channels !== undefined ? args.channels.map((ch) => ch.toLowerCase()) : null
  if (requestedChannels !== null) {
    const existingChannels = new Set(deps.board.listChannels().map((entry) => entry.name))
    for (const ch of requestedChannels) {
      if (!existingChannels.has(ch)) {
        throw new Error(`channel ${JSON.stringify(ch)} does not exist`)
      }
    }
  }

  const availableModels = await deps.adapter.listModels()
  const forkSource = resolveForkSourceMember(deps.board, args.fork)
  const added: Array<Readonly<Record<string, unknown>>> = []

  for (const request of requests) {
    if (request.name.includes('--')) {
      throw new Error(`invalid worker name ${JSON.stringify(request.name)}`)
    }
    deps.board.validateAdd(request.name, {
      by: adder.name,
      maxLiveWorkers: deps.maxLiveWorkers,
    })

    const model = resolveRequestedModel(args.model, adder.model, availableModels)
    const homeChannel =
      requestedChannels !== null && requestedChannels[0] !== undefined
        ? requestedChannels[0]
        : adder.role === 'worker'
          ? deps.board.homeChannelOf(adder)
          : 'main'
    const effectiveChannels =
      requestedChannels !== null
        ? requestedChannels.filter((ch) => ch !== 'main')
        : adder.role === 'worker'
          ? [...adder.channels]
          : []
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
          forkSource !== null
            ? {
                name: forkSource.name,
                conversationId: forkSource.conversation_id,
                ...(forkSource.dsh_session_id !== undefined
                  ? { dshSessionId: forkSource.dsh_session_id }
                  : {}),
                forkNotice: buildForkNotice({
                  sourceConversationId: forkSource.conversation_id ?? forkSource.name,
                  oldArtifactDir: join(deps.artifactDir, forkSource.name),
                  newArtifactDir: join(deps.artifactDir, request.name),
                }),
                forkPreamble: buildForkPreamble({
                  target: request.name,
                  source: forkSource.name,
                }),
              }
            : null,
      })
    } catch (error) {
      deps.board.removePendingMember(request.name)
      deps.workspaces.remove(workspace)
      throw error
    }

    deps.board.updateMemberMetadata(request.name, {
      conversation_id: binding.conversationId,
      ...(binding.dshSubagentName !== undefined
        ? { dsh_subagent_name: binding.dshSubagentName }
        : {}),
      ...(binding.dshSessionId !== undefined ? { dsh_session_id: binding.dshSessionId } : {}),
    })

    const briefText = `@${request.name} ${request.brief}`
    const posted = await deps.board.append({
      agent: adder.name,
      text: briefText,
      channel: homeChannel,
    })
    deps.board.markRead(request.name, posted.seq)
    const updatedMember = deps.board.transitionMember(request.name, {
      type: 'complete_assignment',
      briefSeq: posted.seq,
    })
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
      text: request.brief,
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
