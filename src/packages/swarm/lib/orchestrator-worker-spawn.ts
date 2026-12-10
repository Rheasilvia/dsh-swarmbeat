import { join } from 'node:path'
import type { AddMemberInput } from '#board'
import { buildForkNotice, buildForkPreamble, type SwarmMemberRecord } from '#protocol'
import { buildSystemPrompt } from '#protocol/prompts'
import type { CreatedMemberBinding, SwarmTurnDelivery } from './adapter.ts'
import {
  asOptionalString,
  asString,
  asStringArray,
  buildPlannedRequests,
  parseWorkspaceMode,
  resolveForkSourceMember,
  resolveMemberRole,
  resolveRequestedModel,
  type OrchestratorToolContext,
} from './orchestrator-helpers.ts'

export async function executeAddWorkers(
  ctx: OrchestratorToolContext,
  adder: SwarmMemberRecord,
  args: Readonly<Record<string, unknown>>,
): Promise<Readonly<Record<string, unknown>>> {
  const rawTasks = asStringArray(args['tasks'])
  const tasks = rawTasks !== null && rawTasks.length > 0 ? rawTasks : null
  const rawN = args['n']
  const n = typeof rawN === 'number' && Number.isInteger(rawN) && rawN > 0 ? rawN : null
  if (tasks !== null && n !== null) {
    throw new Error('use either tasks or n, not both')
  }
  const baseName = asString(args['name']).toLowerCase()
  const baseBrief = asString(args['brief'])
  const requests = buildPlannedRequests(baseName, baseBrief, tasks, n)

  const rawChannels = asStringArray(args['channels'])
  const requestedChannels = rawChannels !== null ? rawChannels.map((c) => c.toLowerCase()) : null
  if (requestedChannels !== null) {
    const existingChannels = new Set(ctx.board.listChannels().map((entry) => entry.name))
    for (const ch of requestedChannels) {
      if (!existingChannels.has(ch)) {
        throw new Error(`channel ${JSON.stringify(ch)} does not exist`)
      }
    }
  }

  const availableModels = await ctx.adapter.listModels()
  const workspaceMode = parseWorkspaceMode(args['workspace'])
  const requestedModel = asOptionalString(args['model'])
  const forkSource = resolveForkSourceMember(ctx.board, asOptionalString(args['fork']))
  const added: Array<Readonly<Record<string, unknown>>> = []

  for (const request of requests) {
    if (request.name.includes('--')) {
      throw new Error(`invalid worker name ${JSON.stringify(request.name)}`)
    }
    ctx.board.validateAdd(request.name, {
      by: adder.name,
      maxLiveWorkers: ctx.maxLiveWorkers,
    })

    const model = resolveRequestedModel(requestedModel, adder.model, availableModels)
    const homeChannel =
      requestedChannels !== null && requestedChannels[0] !== undefined
        ? requestedChannels[0]
        : adder.role === 'worker'
          ? ctx.board.homeChannelOf(adder)
          : 'main'
    const effectiveChannels =
      requestedChannels !== null
        ? requestedChannels.filter((ch) => ch !== 'main')
        : adder.role === 'worker'
          ? [...adder.channels]
          : []
    const workspace = ctx.workspaces.create({
      memberName: request.name,
      kind: workspaceMode,
    })
    const role = resolveMemberRole(request.name)
    const systemPrompt = buildSystemPrompt({ role, name: request.name })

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
      wait_since: ctx.board.head,
      last_read_seq: ctx.board.head,
      channels: effectiveChannels,
      added_by: adder.name,
      workspace,
      fork_of: forkSource !== null ? forkSource.name : null,
      boardToolsUnlocked: true,
    }
    ctx.board.addMember(pendingInput)

    let binding: CreatedMemberBinding
    try {
      binding = await ctx.adapter.createMember({
        name: request.name,
        role,
        model,
        brief: request.brief,
        systemPrompt,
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
                  oldArtifactDir: join(ctx.artifactDir, forkSource.name),
                  newArtifactDir: join(ctx.artifactDir, request.name),
                }),
                forkPreamble: buildForkPreamble({
                  target: request.name,
                  source: forkSource.name,
                }),
              }
            : null,
      })
    } catch (error) {
      ctx.board.removePendingMember(request.name)
      ctx.workspaces.remove(workspace)
      throw error
    }

    ctx.board.updateMember(request.name, {
      conversation_id: binding.conversationId,
      ...(binding.dshSubagentName !== undefined
        ? { dsh_subagent_name: binding.dshSubagentName }
        : {}),
      ...(binding.dshSessionId !== undefined ? { dsh_session_id: binding.dshSessionId } : {}),
    })

    const briefText = `@${request.name} ${request.brief}`
    const posted = await ctx.board.append({
      agent: adder.name,
      text: briefText,
      channel: homeChannel,
    })
    const currentAfterPost = ctx.board.member(request.name)
    const alreadyRunning = currentAfterPost?.status === 'working'
    const updatedMember = ctx.board.updateMember(request.name, {
      last_read_seq: posted.seq,
      ...(alreadyRunning
        ? {}
        : {
            wait_since: posted.seq,
            wake_mode: 'mentions',
          }),
    })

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
      if (ctx.isClosed()) return
      Promise.resolve(ctx.adapter.deliverTurn(updatedMember, assignment)).catch(
        (error: unknown) => {
          ctx.logger.error(`worker ${request.name} failed: ${String(error)}`)
        },
      )
    })
  }

  if (adder.role === 'coordinator' && !adder.boardToolsUnlocked) {
    ctx.board.updateMember(adder.name, { board_tools_unlock_pending: true })
  }
  ctx.emitStateChanged()

  const firstName = typeof added[0]?.['name'] === 'string' ? added[0]['name'] : ''
  return {
    ok: true,
    members: added,
    open_board: ctx.openBoard(),
    note: added.length > 1 ? `Added ${String(added.length)} workers.` : `Added ${firstName}.`,
  }
}
