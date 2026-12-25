import type { z } from 'zod'
import {
  getRoleCapabilities,
  resolvePublicRole,
  type SwarmMemberRecord,
  type SwarmToolName,
} from '@shared'
import {
  parseCommandArgs,
  PostMessageArgsSchema,
  ReadBoardArgsSchema,
  StageArtifactArgsSchema,
  SwarmWaitArgsSchema,
} from './command-schemas.ts'
import type { AnyCommandSpec, CommandContext } from './commands.ts'
import { reviewAction } from './independent-review.ts'
import { executeStageArtifact } from './stage-action.ts'
import { executeBoardPost, executeReadBoard } from './swarm-actions.ts'
import {
  executeTaskAction,
  SwarmTaskArgsSchema,
  SwarmTaskToolArgsSchema,
  SwarmThreadToolArgsSchema,
} from './task-actions.ts'
import type {
  SwarmPostMessageToolOutcome,
  SwarmReadBoardToolOutcome,
  SwarmStageArtifactToolOutcome,
  SwarmTaskToolOutcome,
  SwarmToolOutcome,
  SwarmWaitResult,
  SwarmWaitToolOutcome,
} from './tool-outcomes.ts'
import { executeSwarmWait } from './turn-state.ts'

export function buildBoardToolCommands(helpers: {
  readonly defineOpenBoardCommand: <TArgs, TResult extends { readonly ok: true }>(spec: {
    readonly schema: z.ZodType<TArgs>
    readonly mutatesState: boolean | ((input: NoInfer<TArgs>, result: NoInfer<TResult>) => boolean)
    readonly authorize?: (actor: SwarmMemberRecord) => void
    readonly execute: (
      ctx: CommandContext,
      actor: SwarmMemberRecord,
      input: TArgs,
    ) => Promise<TResult> | TResult
  }) => AnyCommandSpec<TResult & { readonly open_board: string }>
  readonly defineDirectCommand: <
    TArgs,
    TResult extends { readonly ok: true } | { readonly ok: false },
  >(spec: {
    readonly schema: z.ZodType<TArgs>
    readonly mutatesState: boolean | ((input: NoInfer<TArgs>, result: NoInfer<TResult>) => boolean)
    readonly authorize?: (actor: SwarmMemberRecord) => void
    readonly execute: (
      ctx: CommandContext,
      actor: SwarmMemberRecord,
      input: TArgs,
    ) => Promise<TResult> | TResult
  }) => AnyCommandSpec<TResult>
}): {
  readonly [K in Exclude<SwarmToolName, 'swarm'>]: AnyCommandSpec<SwarmToolOutcome<K>>
} {
  const { defineOpenBoardCommand, defineDirectCommand } = helpers
  const runTaskOp = async (
    ctx: CommandContext,
    actor: SwarmMemberRecord,
    taskOp: string,
    rest: Readonly<Record<string, unknown>>,
  ) => {
    const parsed = parseCommandArgs(SwarmTaskArgsSchema, { ...rest, task_op: taskOp })
    const res = await executeTaskAction(
      {
        board: ctx.board,
        emitStateChanged: ctx.emitStateChanged,
        isRetiring: (n: string) => ctx.retireCoordinator.isRetiring(n),
      },
      actor,
      parsed,
    )
    if (taskOp !== 'list' && taskOp !== 'get') ctx.stallController.recordProgress()
    const next = res.task && reviewAction(ctx.board, res.task)
    return next ? { ...res, next_action: next } : res
  }

  return {
    swarm_thread: defineOpenBoardCommand({
      schema: SwarmThreadToolArgsSchema,
      mutatesState: false,
      authorize: (actor) => {
        if (resolvePublicRole(actor) !== 'coordinator')
          throw new Error('only the coordinator can call swarm_thread')
      },
      execute: (ctx, actor, { action, ...rest }) =>
        runTaskOp(
          ctx,
          actor,
          action === 'create' ? 'create_thread' : action === 'update' ? 'update_thread' : action,
          rest,
        ),
    }) satisfies AnyCommandSpec<SwarmTaskToolOutcome>,

    swarm_task: defineOpenBoardCommand({
      schema: SwarmTaskToolArgsSchema,
      mutatesState: false,
      execute: (ctx, actor, { action, ...rest }) =>
        runTaskOp(ctx, actor, action.trim().toLowerCase(), rest),
    }) satisfies AnyCommandSpec<SwarmTaskToolOutcome>,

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
        if (!ctx.channelsEnabled && input.channel !== undefined && input.channel !== null)
          throw new Error('channels are disabled: post_message does not accept channel')
        return executeBoardPost(ctx, actor, input)
      },
    }) satisfies AnyCommandSpec<SwarmPostMessageToolOutcome>,

    read_board: defineOpenBoardCommand({
      schema: ReadBoardArgsSchema,
      mutatesState: false,
      execute: (ctx, actor, input) => executeReadBoard(ctx, actor, input),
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
      execute: (ctx, actor, input) => executeStageArtifact(ctx, actor, input),
    }) satisfies AnyCommandSpec<SwarmStageArtifactToolOutcome>,
  }
}
