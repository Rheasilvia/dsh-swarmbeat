import type { z } from 'zod'
import {
  getRoleCapabilities,
  resolvePublicRole,
  type SwarmMemberRecord,
  type SwarmToolName,
} from '@shared'
import {
  PostMessageArgsSchema,
  ReadBoardArgsSchema,
  StageArtifactArgsSchema,
  SwarmWaitArgsSchema,
} from './command-schemas.ts'
import type { AnyCommandSpec, CommandContext } from './commands.ts'
import { executeStageArtifact } from './stage-action.ts'
import { executeBoardPost, executeReadBoard } from './swarm-actions.ts'
import type {
  SwarmPostMessageToolOutcome,
  SwarmReadBoardToolOutcome,
  SwarmStageArtifactToolOutcome,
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
  return {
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
            canMonitorPostStall: (candidate) => ctx.stallController.canMonitorPostStall(candidate),
            assertMonitorCanPost: (candidate, text) =>
              ctx.stallController.assertMonitorCanPost(candidate, text),
            onBoardProgress: () => ctx.stallController.recordProgress(),
            onWorkerPost: (name, seq, outcome) =>
              ctx.turnState.recordWorkerPost(name, seq, outcome),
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
}
