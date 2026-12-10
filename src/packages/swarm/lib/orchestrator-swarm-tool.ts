import { buildModelSwitchNotice, type SwarmMemberRecord } from '#protocol'
import {
  asOptionalString,
  asString,
  expandKillMemberTargets,
  resolveRequestedModel,
  type OrchestratorToolContext,
} from './orchestrator-helpers.ts'
import { executeAddWorkers } from './orchestrator-worker-spawn.ts'

async function executeKillMembers(
  ctx: OrchestratorToolContext,
  actor: SwarmMemberRecord,
  args: Readonly<Record<string, unknown>>,
): Promise<Readonly<Record<string, unknown>>> {
  const raw = asString(args['name'])
  const targets = expandKillMemberTargets(ctx.board, raw)
  if (targets.length === 0) {
    throw new Error(`no swarm member named ${JSON.stringify(raw)}`)
  }
  const killed: string[] = []
  for (const targetName of targets) {
    const target = ctx.board.member(targetName)
    if (target === null) {
      throw new Error(`no swarm member named ${JSON.stringify(targetName)}`)
    }
    if (target.role === 'coordinator') {
      throw new Error('the coordinator cannot be killed')
    }
    if (actor.role !== 'coordinator' && target.added_by !== actor.name) {
      throw new Error(`only the coordinator or the member that added @${target.name} can kill it`)
    }
    if (target.killed) continue
    const updated = ctx.board.updateMember(target.name, {
      killed: true,
      status: 'stopped',
      phase: 'killed',
      wake_mode: 'working',
      wait_since: 0,
    })
    ctx.stopMonitorTimer(target.name)
    await ctx.adapter.stopMember(updated)
    ctx.workspaces.remove(target.workspace)
    killed.push(target.name)
    await ctx.board.postSystem(
      `@${target.name} killed by @${actor.name}; the name cannot be reused.`,
    )
  }
  ctx.emitStateChanged()
  return { ok: true, killed, open_board: ctx.openBoard() }
}

async function executeSwitchModel(
  ctx: OrchestratorToolContext,
  actor: SwarmMemberRecord,
  args: Readonly<Record<string, unknown>>,
): Promise<Readonly<Record<string, unknown>>> {
  let rawName = asOptionalString(args['name']) ?? actor.name
  if (rawName.startsWith('@')) rawName = rawName.slice(1)
  const target = ctx.board.member(rawName)
  if (target === null) {
    throw new Error(`no swarm member named ${JSON.stringify(rawName)}`)
  }
  if (target.killed) {
    throw new Error(`member ${JSON.stringify(rawName)} has been killed`)
  }
  if (
    actor.role !== 'coordinator' &&
    target.name !== actor.name &&
    target.added_by !== actor.name
  ) {
    throw new Error('a worker can switch only its own model and the models of workers it added')
  }
  if (target.name !== actor.name && target.status === 'working') {
    throw new Error(
      `@${target.name} is working; wait for its turn to stop before switching its model`,
    )
  }
  const requestedModel = asOptionalString(args['model'])
  if (target.name === actor.name && requestedModel === undefined) {
    throw new Error('model is required when switching your own model')
  }

  const availableModels = await ctx.adapter.listModels()
  const nextModel = resolveRequestedModel(requestedModel, actor.model, availableModels)
  const wasPaused = target.paused
  const isSelf = target.name === actor.name
  const updated = ctx.board.updateMember(target.name, {
    model: nextModel,
    desired_model: nextModel,
    applied_model: nextModel,
    paused: false,
    status: isSelf ? target.status : 'waiting',
    phase: wasPaused ? 'running' : target.phase,
    wake_mode: isSelf ? target.wake_mode : 'mentions',
    wait_since: isSelf ? target.wait_since : ctx.board.head,
  })
  const notice = buildModelSwitchNotice({
    actor: actor.name,
    model: nextModel,
    isSelf,
  })
  await ctx.adapter.switchModel(updated, nextModel, notice)
  await ctx.board.postSystem(
    `Model switched: @${target.name} -> ${nextModel}${wasPaused ? ' (resuming from quota pause)' : ''}.`,
  )
  ctx.emitStateChanged()
  return {
    ok: true,
    name: target.name,
    model: nextModel,
    conversation_id: target.conversation_id,
    open_board: ctx.openBoard(),
  }
}

function executeChannelAction(
  ctx: OrchestratorToolContext,
  actor: SwarmMemberRecord,
  args: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const op = asString(args['op'])
  switch (op) {
    case 'list':
      return { ok: true, channels: ctx.board.listChannels(), open_board: ctx.openBoard() }
    case 'create': {
      const ch = ctx.board.createChannel({
        name: asString(args['channel']),
        topic: asString(args['topic']),
        by: actor.name,
      })
      ctx.emitStateChanged()
      return { ok: true, channel: ch, open_board: ctx.openBoard() }
    }
    case 'archive': {
      const ch = ctx.board.archiveChannel({
        name: asString(args['channel']),
        by: actor.name,
      })
      ctx.emitStateChanged()
      return { ok: true, archived: ch.name, open_board: ctx.openBoard() }
    }
    case 'subscribe':
    case 'unsubscribe': {
      const rawTarget = asOptionalString(args['name'])
      const targetName = rawTarget ?? actor.name
      if (
        actor.role !== 'coordinator' &&
        targetName.toLowerCase() !== actor.name &&
        ctx.board.member(targetName)?.added_by !== actor.name
      ) {
        throw new Error('a worker can move only itself and its own helpers between channels')
      }
      const channel = asString(args['channel'])
      const updated =
        op === 'subscribe'
          ? ctx.board.subscribe({ name: targetName, channel, by: actor.name })
          : ctx.board.unsubscribe({ name: targetName, channel, by: actor.name })
      ctx.emitStateChanged()
      return {
        ok: true,
        name: updated.name,
        channels: updated.channels,
        open_board: ctx.openBoard(),
      }
    }
    default:
      throw new Error(
        `unknown channel op ${JSON.stringify(op)}; use create, archive, subscribe, unsubscribe or list`,
      )
  }
}

export async function executeManageSwarm(
  ctx: OrchestratorToolContext,
  member: SwarmMemberRecord,
  args: Readonly<Record<string, unknown>>,
): Promise<Readonly<Record<string, unknown>>> {
  const action = asString(args['action'])
  switch (action) {
    case 'title': {
      if (member.role !== 'coordinator') {
        throw new Error('only the coordinator can name the swarm')
      }
      ctx.board.setTitle(asString(args['title']))
      ctx.emitStateChanged()
      return { ok: true, title: ctx.board.title, open_board: ctx.openBoard() }
    }
    case 'status':
      return { ok: true, ...ctx.board.status(), open_board: ctx.openBoard() }
    case 'models': {
      const models = await ctx.adapter.listModels()
      return {
        ok: true,
        models,
        note: 'Leave model unset to use your own model.',
      }
    }
    case 'add':
      return executeAddWorkers(ctx, member, args)
    case 'kill':
      return executeKillMembers(ctx, member, args)
    case 'model':
      return executeSwitchModel(ctx, member, args)
    case 'channel':
      return executeChannelAction(ctx, member, args)
    default:
      throw new Error(
        `unknown swarm action ${JSON.stringify(action)}; use status, models, add, model, kill, title or channel`,
      )
  }
}
