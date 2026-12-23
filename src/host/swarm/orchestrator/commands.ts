import type { z } from 'zod'
import type { Board } from '@host/board'
import {
  getPublicRoleCapabilities,
  getRoleCapabilities,
  resolvePublicRole,
  SWARM_ACTION_NAMES,
  SWARM_TOOL_NAMES,
  type SwarmActionName,
  type SwarmMemberRecord,
  type SwarmToolName,
} from '@shared'
import type { WakeEngine } from '@host/wake'
import type { WorkspaceManager } from '@host/workspace'
import type { SwarmAgentAdapter } from '../adapter.ts'
import { createAddFailure } from './add-preflight.ts'
import {
  formatCommandValidationError,
  parseCommandArgs,
  PostMessageArgsSchema,
  ReadBoardArgsSchema,
  StageArtifactArgsSchema,
  SwarmActionEnvelopeSchema,
  SwarmActionNameSchema,
  SwarmAddArgsSchema,
  SwarmChannelArgsSchema,
  SwarmKillArgsSchema,
  SwarmModelArgsSchema,
  SwarmModelsArgsSchema,
  SwarmStatusArgsSchema,
  SwarmTitleArgsSchema,
  SwarmWaitArgsSchema,
} from './command-schemas.ts'
import { assertSwarmToolAllowedWhenFinished } from './helpers.ts'
import { MemberControlSchema, type MemberControl } from './member-control.ts'
import type { SwarmLifecycle } from './lifecycle.ts'
import { executeStageArtifact } from './stage-action.ts'
import {
  executeBoardPost,
  executeChannelAction,
  executeKillMembers,
  executeReadBoard,
  executeSwitchModel,
} from './swarm-actions.ts'
import type {
  SwarmActionToolOutcome,
  SwarmAddToolOutcome,
  SwarmKillToolOutcome,
  SwarmModelsToolOutcome,
  SwarmModelToolOutcome,
  SwarmPostMessageToolOutcome,
  SwarmReadBoardToolOutcome,
  SwarmStageArtifactToolOutcome,
  SwarmStatusToolOutcome,
  SwarmTitleToolOutcome,
  SwarmToolOutcome,
  SwarmWaitResult,
  SwarmWaitToolOutcome,
} from './tool-outcomes.ts'
import { executeSwarmWait, type TurnStateTracker } from './turn-state.ts'
import type { SwarmAddOutcome } from './worker-spawn.ts'
import type { WorkerSpawner } from './worker-spawner.ts'

export interface CommandContext {
  readonly memberControl: MemberControl
  readonly board: Board
  readonly wake: WakeEngine
  readonly workspaces: WorkspaceManager
  readonly adapter: SwarmAgentAdapter
  readonly lifecycle: SwarmLifecycle
  readonly spawner: WorkerSpawner
  readonly turnState: TurnStateTracker
  readonly channelsEnabled: boolean
  readonly openBoard: () => string
  readonly stopMonitorTimer: (name: string) => void
  readonly emitStateChanged: () => void
}

type CommandResult = { readonly ok: true } | { readonly ok: false }

interface BaseCommandSpec<TArgs, TResult extends CommandResult, TOutcome> {
  readonly schema: z.ZodType<TArgs>
  readonly mutatesState: boolean | ((input: NoInfer<TArgs>, result: NoInfer<TResult>) => boolean)
  readonly authorize?: (actor: SwarmMemberRecord) => void
  readonly onValidationError?: (reason: string) => TOutcome
  readonly execute: (
    ctx: CommandContext,
    actor: SwarmMemberRecord,
    input: TArgs,
  ) => Promise<TResult> | TResult
}

type AnyCommandSpec<TOutcome> = {
  readonly run: (
    ctx: CommandContext,
    actor: SwarmMemberRecord,
    rawArgs: Readonly<Record<string, unknown>>,
  ) => Promise<TOutcome>
}

async function runCommandSpec<TArgs, TResult extends CommandResult, TOutcome>(
  ctx: CommandContext,
  actor: SwarmMemberRecord,
  rawArgs: Readonly<Record<string, unknown>>,
  spec: BaseCommandSpec<TArgs, TResult, TOutcome>,
  finalize: (result: TResult, openBoard: string) => TOutcome,
): Promise<TOutcome> {
  spec.authorize?.(actor)
  const parsed = spec.schema.safeParse(rawArgs)
  if (!parsed.success) {
    const reason = formatCommandValidationError(parsed.error)
    if (spec.onValidationError !== undefined) {
      return spec.onValidationError(reason)
    }
    throw new Error(reason)
  }
  const result = await spec.execute(ctx, actor, parsed.data)
  const shouldEmit =
    typeof spec.mutatesState === 'function'
      ? spec.mutatesState(parsed.data, result)
      : result.ok && spec.mutatesState
  if (shouldEmit) {
    ctx.emitStateChanged()
  }
  return finalize(result, ctx.openBoard())
}

function defineDirectCommand<TArgs, TResult extends CommandResult>(
  spec: BaseCommandSpec<TArgs, TResult, TResult>,
): AnyCommandSpec<TResult> {
  return {
    run: (ctx, actor, rawArgs) => runCommandSpec(ctx, actor, rawArgs, spec, (result) => result),
  }
}

function defineOpenBoardCommand<TArgs, TResult extends { readonly ok: true }>(spec: {
  readonly schema: z.ZodType<TArgs>
  readonly mutatesState: boolean | ((input: NoInfer<TArgs>, result: NoInfer<TResult>) => boolean)
  readonly authorize?: (actor: SwarmMemberRecord) => void
  readonly execute: (
    ctx: CommandContext,
    actor: SwarmMemberRecord,
    input: TArgs,
  ) => Promise<TResult> | TResult
}): AnyCommandSpec<TResult & { readonly open_board: string }> {
  const openSpec: BaseCommandSpec<TArgs, TResult, TResult & { readonly open_board: string }> = {
    schema: spec.schema,
    mutatesState: spec.mutatesState,
    ...(spec.authorize !== undefined ? { authorize: spec.authorize } : {}),
    execute: spec.execute,
  }
  return {
    run: (ctx, actor, rawArgs) =>
      runCommandSpec(ctx, actor, rawArgs, openSpec, (result, openBoard) => ({
        ...result,
        open_board: openBoard,
      })),
  }
}

const SWARM_TOOL_NAME_SET = new Set<string>(SWARM_TOOL_NAMES)

function isToolName(value: string): value is SwarmToolName {
  return SWARM_TOOL_NAME_SET.has(value)
}

const controlCommand = defineDirectCommand({
  schema: MemberControlSchema,
  mutatesState: true,
  execute: (ctx, actor, input) => ctx.memberControl.execute(actor, input),
})

const SWARM_ACTION_COMMANDS: {
  readonly [K in SwarmActionName]: AnyCommandSpec<SwarmActionToolOutcome>
} = {
  interrupt: controlCommand,
  resume: controlCommand,
  title: defineOpenBoardCommand({
    schema: SwarmTitleArgsSchema,
    mutatesState: true,
    authorize: (actor) => {
      if (!getRoleCapabilities(actor).canSetTitle) {
        throw new Error('only the coordinator can name the swarm')
      }
    },
    execute: (ctx, _actor, input) => {
      ctx.board.setTitle(input.title)
      return { ok: true as const, title: ctx.board.title }
    },
  }) satisfies AnyCommandSpec<SwarmTitleToolOutcome>,

  status: defineOpenBoardCommand({
    schema: SwarmStatusArgsSchema,
    mutatesState: false,
    execute: (ctx, actor) => {
      const status = ctx.board.status()
      const text = ctx.board.statusMarkdown(status, { channels: ctx.channelsEnabled })
      return {
        ok: true as const,
        ...status,
        text,
        ...(getRoleCapabilities(actor).requiresBoardToolUnlock &&
        !actor.boardToolsUnlocked &&
        actor.board_tools_unlock_pending === true
          ? {
              note: 'Board tools (read_board, post_message, swarm_wait, stage_artifact) remain locked until you end this turn. Stop calling tools and send a brief message to the user now so your next turn wakes with board tools unlocked.',
            }
          : {}),
      }
    },
  }) satisfies AnyCommandSpec<SwarmStatusToolOutcome>,

  models: defineDirectCommand({
    schema: SwarmModelsArgsSchema,
    mutatesState: false,
    execute: async (ctx) => {
      const models = await ctx.adapter.listModels()
      return {
        ok: true as const,
        models,
        note: 'Leave model unset to use your own model.',
      }
    },
  }) satisfies AnyCommandSpec<SwarmModelsToolOutcome>,

  add: {
    run: (ctx, actor, rawArgs) =>
      runCommandSpec(
        ctx,
        actor,
        rawArgs,
        {
          schema: SwarmAddArgsSchema,
          mutatesState: (_input, result: SwarmAddOutcome) =>
            result.ok || (result.code === 'partial_failure' && result.started.length > 0),
          onValidationError: (reason) => createAddFailure('invalid_request', reason),
          execute: (commandCtx, commandActor, input) =>
            commandCtx.spawner.addWorkers(commandActor, input),
        },
        (result, openBoard): SwarmAddToolOutcome =>
          result.ok ? { ...result, open_board: openBoard } : result,
      ),
  } satisfies AnyCommandSpec<SwarmAddToolOutcome>,

  kill: defineOpenBoardCommand({
    schema: SwarmKillArgsSchema,
    mutatesState: true,
    authorize: (actor) => {
      if (!getPublicRoleCapabilities(actor).canAddHelpers)
        throw new Error(`${resolvePublicRole(actor)} members cannot kill swarm members`)
    },
    execute: (ctx, actor, input) => {
      const { board, workspaces, adapter, stopMonitorTimer } = ctx
      return executeKillMembers({ board, workspaces, adapter, stopMonitorTimer }, actor, input)
    },
  }) satisfies AnyCommandSpec<SwarmKillToolOutcome>,

  model: defineOpenBoardCommand({
    schema: SwarmModelArgsSchema,
    mutatesState: true,
    execute: async (ctx, actor, input) => {
      const result = await executeSwitchModel(
        { board: ctx.board, adapter: ctx.adapter },
        actor,
        input,
      )
      if (result.targets.some((name) => name === actor.name)) {
        ctx.turnState.markSelfModelSwitch(actor.name)
      }
      return result
    },
  }) satisfies AnyCommandSpec<SwarmModelToolOutcome>,

  channel: defineOpenBoardCommand({
    schema: SwarmChannelArgsSchema,
    mutatesState: (input) => input.op !== 'list',
    execute: (ctx, actor, input) => executeChannelAction(ctx.board, actor, input),
  }),
}

const BOARD_TOOL_COMMANDS: {
  readonly [K in Exclude<SwarmToolName, 'swarm'>]: AnyCommandSpec<SwarmToolOutcome<K>>
} = {
  post_message: defineOpenBoardCommand({
    schema: PostMessageArgsSchema,
    mutatesState: true,
    authorize: (actor) => {
      if (!getRoleCapabilities(actor).canPostMessage) {
        throw new Error(
          'narrator members are read-only on the board and cannot call post_message; write updates to view.json and call swarm_wait instead',
        )
      }
    },
    execute: (ctx, actor, input) => {
      if (!ctx.channelsEnabled && input.channel !== undefined && input.channel !== null) {
        throw new Error('channels are disabled: post_message does not accept channel')
      }
      return executeBoardPost(
        {
          board: ctx.board,
          wake: ctx.wake,
          lifecycle: ctx.lifecycle,
          hasPendingAdds: () => ctx.spawner.hasPendingAdds(),
          coordinatorDeferredPark: ctx.turnState.deferredParkOf('coordinator').active,
          onWorkerPost: (name, seq, outcome) => ctx.turnState.recordWorkerPost(name, seq, outcome),
        },
        actor,
        input,
      )
    },
  }) satisfies AnyCommandSpec<SwarmPostMessageToolOutcome>,

  read_board: defineOpenBoardCommand({
    schema: ReadBoardArgsSchema,
    mutatesState: false,
    execute: (ctx, actor, input) =>
      executeReadBoard(
        {
          board: ctx.board,
          channelsEnabled: ctx.channelsEnabled,
          emitStateChanged: ctx.emitStateChanged,
        },
        actor,
        input,
      ),
  }) satisfies AnyCommandSpec<SwarmReadBoardToolOutcome>,

  swarm_wait: defineOpenBoardCommand({
    schema: SwarmWaitArgsSchema,
    mutatesState: (_input, result: SwarmWaitResult) =>
      !('deferred' in result && result.deferred === true),
    execute: (ctx, actor, input) => executeSwarmWait(ctx, actor, input),
  }) satisfies AnyCommandSpec<SwarmWaitToolOutcome>,

  stage_artifact: defineDirectCommand({
    schema: StageArtifactArgsSchema,
    mutatesState: false,
    authorize: (actor) => {
      if (!getRoleCapabilities(actor).canStageArtifact)
        throw new Error(`${resolvePublicRole(actor)} members cannot call stage_artifact`)
    },
    execute: (ctx, actor, input) =>
      executeStageArtifact({ board: ctx.board, workspaces: ctx.workspaces }, actor, input),
  }) satisfies AnyCommandSpec<SwarmStageArtifactToolOutcome>,
}

export async function dispatchToolCommand<T extends SwarmToolName>(
  ctx: CommandContext,
  memberName: string,
  toolName: T,
  rawArgs: Readonly<Record<string, unknown>>,
): Promise<SwarmToolOutcome<T>>
export async function dispatchToolCommand(
  ctx: CommandContext,
  memberName: string,
  toolName: string,
  rawArgs: Readonly<Record<string, unknown>>,
): Promise<SwarmToolOutcome>
export async function dispatchToolCommand(
  ctx: CommandContext,
  memberName: string,
  toolName: string,
  rawArgs: Readonly<Record<string, unknown>>,
): Promise<SwarmToolOutcome> {
  if (!isToolName(toolName)) {
    throw new Error(`unknown tool: ${JSON.stringify(toolName)}`)
  }
  const member = ctx.board.member(memberName)
  if (member === null || member.killed) {
    throw new Error(`no active swarm member named ${JSON.stringify(memberName)}`)
  }
  const closing = ctx.lifecycle.isClosingOrFinished()
  assertSwarmToolAllowedWhenFinished(ctx.board, member, toolName, rawArgs, closing)
  if (member.manual_pause) throw new Error('Manually paused member cannot execute swarm tools.')
  if (
    toolName !== 'swarm' &&
    getRoleCapabilities(member).requiresBoardToolUnlock &&
    !member.boardToolsUnlocked
  ) {
    throw new Error(
      'post_message, read_board, swarm_wait and stage_artifact are not available until your next turn; end your turn, and a post that names @coordinator wakes you.',
    )
  }
  if (toolName === 'swarm') {
    const envelope = parseCommandArgs(SwarmActionEnvelopeSchema, rawArgs)
    const parsedAction = SwarmActionNameSchema.safeParse(envelope.action)
    if (!parsedAction.success || (!ctx.channelsEnabled && parsedAction.data === 'channel')) {
      const allowedActions = ctx.channelsEnabled
        ? SWARM_ACTION_NAMES
        : SWARM_ACTION_NAMES.filter((action) => action !== 'channel')
      throw new Error(
        !ctx.channelsEnabled && parsedAction.success && parsedAction.data === 'channel'
          ? `channels are disabled: unknown swarm action "channel"; use ${allowedActions.join(', ')}`
          : `unknown swarm action ${JSON.stringify(envelope.action)}; use ${allowedActions.join(', ')}`,
      )
    }
    return SWARM_ACTION_COMMANDS[parsedAction.data].run(ctx, member, rawArgs)
  }
  return BOARD_TOOL_COMMANDS[toolName].run(ctx, member, rawArgs)
}
