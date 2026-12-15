import type { z } from 'zod'
import type { Board, ReadBoardResult } from '@host/board'
import {
  getRoleCapabilities,
  parseMentions,
  SWARM_TOOL_NAMES,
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
  SwarmActionEnvelopeSchema,
  SwarmAddArgsSchema,
  SwarmChannelArgsSchema,
  SwarmKillArgsSchema,
  SwarmModelArgsSchema,
  SwarmModelsArgsSchema,
  SwarmStatusArgsSchema,
  SwarmTitleArgsSchema,
  SwarmWaitArgsSchema,
} from './command-schemas.ts'
import { shouldWarnUnaddressedPost } from './helpers.ts'
import type { SwarmLifecycle } from './lifecycle.ts'
import { executeChannelAction, executeKillMembers, executeSwitchModel } from './swarm-actions.ts'
import type { SwarmAddOutcome } from './worker-spawn.ts'
import type { WorkerSpawner } from './worker-spawner.ts'

export interface CommandContext {
  readonly board: Board
  readonly wake: WakeEngine
  readonly workspaces: WorkspaceManager
  readonly adapter: SwarmAgentAdapter
  readonly lifecycle: SwarmLifecycle
  readonly spawner: WorkerSpawner
  readonly openBoard: () => string
  readonly stopMonitorTimer: (name: string) => void
  readonly emitStateChanged: () => void
}

type CommandResult = { readonly ok: true } | { readonly ok: false }

interface CommandSpec<TArgs, TResult extends CommandResult> {
  readonly schema: z.ZodType<TArgs>
  readonly mutatesState: boolean | ((input: NoInfer<TArgs>, result: NoInfer<TResult>) => boolean)
  readonly includeOpenBoard: boolean
  readonly authorize?: (actor: SwarmMemberRecord) => void
  readonly onValidationError?: (reason: string) => TResult
  readonly execute: (
    ctx: CommandContext,
    actor: SwarmMemberRecord,
    input: TArgs,
  ) => Promise<TResult> | TResult
}

type AnyCommandSpec = {
  readonly run: (
    ctx: CommandContext,
    actor: SwarmMemberRecord,
    rawArgs: Readonly<Record<string, unknown>>,
  ) => Promise<Readonly<Record<string, unknown>>>
}

function toRecord<T extends CommandResult>(result: T): Readonly<Record<string, unknown>> {
  return { ...result }
}

function defineCommand<TArgs, TResult extends CommandResult>(
  spec: CommandSpec<TArgs, TResult>,
): AnyCommandSpec {
  return {
    run: async (ctx, actor, rawArgs) => {
      const parsed = spec.schema.safeParse(rawArgs)
      if (!parsed.success) {
        const reason = formatCommandValidationError(parsed.error)
        if (spec.onValidationError !== undefined) {
          return toRecord(spec.onValidationError(reason))
        }
        throw new Error(reason)
      }
      spec.authorize?.(actor)
      const result = await spec.execute(ctx, actor, parsed.data)
      const shouldEmit =
        typeof spec.mutatesState === 'function'
          ? spec.mutatesState(parsed.data, result)
          : result.ok && spec.mutatesState
      if (shouldEmit) {
        ctx.emitStateChanged()
      }
      if (!result.ok) {
        return toRecord(result)
      }
      const record = toRecord(result)
      return spec.includeOpenBoard ? { ...record, open_board: ctx.openBoard() } : record
    },
  }
}

const SWARM_TOOL_NAME_SET = new Set<string>(SWARM_TOOL_NAMES)

function isToolName(value: string): value is SwarmToolName {
  return SWARM_TOOL_NAME_SET.has(value)
}

async function executeBoardPost(
  ctx: CommandContext,
  actor: SwarmMemberRecord,
  input: z.infer<typeof PostMessageArgsSchema>,
): Promise<{
  readonly ok: true
  readonly seq: number
  readonly warnings: readonly string[]
  readonly head: number
}> {
  const closing =
    actor.role === 'coordinator' &&
    /^\s*\[done\]/.test(input.text) &&
    parseMentions(input.text, { acceptUnknownChannels: true }).ordered.length === 0
  if (closing) {
    const posted = await ctx.lifecycle.finishFromCoordinatorPost(actor, {
      hasPendingAdds: ctx.spawner.hasPendingAdds(),
      postMessage: () =>
        ctx.board.append({
          agent: actor.name,
          text: input.text,
          channel: input.channel ?? null,
        }),
    })
    return {
      ok: true,
      seq: posted.seq,
      warnings: [...posted.warnings],
      head: ctx.board.head,
    }
  }
  const posted = await ctx.board.append({
    agent: actor.name,
    text: input.text,
    channel: input.channel ?? null,
  })
  const warnings = [...posted.warnings]
  if (shouldWarnUnaddressedPost(ctx.board, actor, input.text)) {
    warnings.push(
      'No member was @mentioned; @coordinator is parked in mentions mode and will not wake from this post. Post a follow-up mentioning @coordinator (or the next @peer) if someone should act now.',
    )
  }
  const current = ctx.board.member(actor.name) ?? actor
  if (current.last_read_seq < posted.seq) {
    const firstUnread = ctx.wake.unreadMentions(current).find((msg) => msg.seq < posted.seq)
    if (firstUnread !== undefined) {
      warnings.push(
        `Unread #${String(firstUnread.seq)} calls on you. Call read_board with since=${String(current.last_read_seq)} and no filters to catch up.`,
      )
    }
  }
  return {
    ok: true,
    seq: posted.seq,
    warnings,
    head: ctx.board.head,
  }
}

const SWARM_ACTION_COMMANDS = {
  title: defineCommand({
    schema: SwarmTitleArgsSchema,
    mutatesState: true,
    includeOpenBoard: true,
    authorize: (actor) => {
      if (!getRoleCapabilities(actor).canSetTitle) {
        throw new Error('only the coordinator can name the swarm')
      }
    },
    execute: (ctx, _actor, input) => {
      ctx.board.setTitle(input.title)
      return { ok: true, title: ctx.board.title }
    },
  }),

  status: defineCommand({
    schema: SwarmStatusArgsSchema,
    mutatesState: false,
    includeOpenBoard: true,
    execute: (ctx, actor) => ({
      ok: true,
      ...ctx.board.status(),
      ...(getRoleCapabilities(actor).requiresBoardToolUnlock &&
      !actor.boardToolsUnlocked &&
      actor.board_tools_unlock_pending === true
        ? {
            note: 'Board tools (read_board, post_message, swarm_wait) remain locked until you end this turn. Stop calling tools and send a brief message to the user now so your next turn wakes with board tools unlocked.',
          }
        : {}),
    }),
  }),

  models: defineCommand({
    schema: SwarmModelsArgsSchema,
    mutatesState: false,
    includeOpenBoard: false,
    execute: async (ctx) => {
      const models = await ctx.adapter.listModels()
      return {
        ok: true,
        models,
        note: 'Leave model unset to use your own model.',
      }
    },
  }),

  add: defineCommand({
    schema: SwarmAddArgsSchema,
    mutatesState: (_input, result: SwarmAddOutcome) =>
      result.ok || (result.code === 'partial_failure' && result.started.length > 0),
    includeOpenBoard: true,
    onValidationError: (reason) => createAddFailure('invalid_request', reason),
    execute: (ctx, actor, input) => ctx.spawner.addWorkers(actor, input),
  }),

  kill: defineCommand({
    schema: SwarmKillArgsSchema,
    mutatesState: true,
    includeOpenBoard: true,
    execute: (ctx, actor, input) =>
      executeKillMembers(
        {
          board: ctx.board,
          workspaces: ctx.workspaces,
          adapter: ctx.adapter,
          stopMonitorTimer: ctx.stopMonitorTimer,
        },
        actor,
        input,
      ),
  }),

  model: defineCommand({
    schema: SwarmModelArgsSchema,
    mutatesState: true,
    includeOpenBoard: true,
    execute: (ctx, actor, input) =>
      executeSwitchModel(
        {
          board: ctx.board,
          adapter: ctx.adapter,
        },
        actor,
        input,
      ),
  }),

  channel: defineCommand({
    schema: SwarmChannelArgsSchema,
    mutatesState: (input, result) => result.ok && input.op !== 'list',
    includeOpenBoard: true,
    execute: (ctx, actor, input) => executeChannelAction(ctx.board, actor, input),
  }),
} as const

type SwarmActionName = keyof typeof SWARM_ACTION_COMMANDS

function isSwarmActionName(value: string): value is SwarmActionName {
  return Object.hasOwn(SWARM_ACTION_COMMANDS, value)
}

const BOARD_TOOL_COMMANDS: Readonly<Record<Exclude<SwarmToolName, 'swarm'>, AnyCommandSpec>> = {
  post_message: defineCommand({
    schema: PostMessageArgsSchema,
    mutatesState: true,
    includeOpenBoard: true,
    authorize: (actor) => {
      if (!getRoleCapabilities(actor).canPostMessage) {
        throw new Error('narrator members are read-only on the board and cannot call post_message')
      }
    },
    execute: executeBoardPost,
  }),

  read_board: defineCommand({
    schema: ReadBoardArgsSchema,
    mutatesState: false,
    includeOpenBoard: true,
    execute: (ctx, actor, input) => {
      if (input.status === true) {
        return { ok: true, status: ctx.board.status() }
      }
      const page: ReadBoardResult = ctx.board.read(actor.name, {
        since: input.since ?? null,
        limit: input.limit ?? 20,
        seqs: input.seqs ?? null,
        channel: input.channel ?? null,
      })
      return { ok: true, ...page }
    },
  }),

  swarm_wait: defineCommand({
    schema: SwarmWaitArgsSchema,
    mutatesState: true,
    includeOpenBoard: true,
    execute: (ctx, actor, input) => {
      const result = ctx.wake.park(actor.name, {
        since: input.since,
        mentionsOnly: input.mentions_only !== false,
      })
      return {
        ok: true,
        ...result,
      }
    },
  }),
}

export async function dispatchToolCommand(
  ctx: CommandContext,
  memberName: string,
  toolName: string,
  rawArgs: Readonly<Record<string, unknown>>,
): Promise<Readonly<Record<string, unknown>>> {
  if (!isToolName(toolName)) {
    throw new Error(`unknown tool: ${JSON.stringify(toolName)}`)
  }
  const member = ctx.board.member(memberName)
  if (member === null || member.killed) {
    throw new Error(`no active swarm member named ${JSON.stringify(memberName)}`)
  }
  if (
    toolName !== 'swarm' &&
    getRoleCapabilities(member).requiresBoardToolUnlock &&
    !member.boardToolsUnlocked
  ) {
    throw new Error(
      'post_message, read_board and swarm_wait are not available until your next turn; end your turn, and a post that names @coordinator wakes you.',
    )
  }
  if (toolName === 'swarm') {
    const envelope = parseCommandArgs(SwarmActionEnvelopeSchema, rawArgs)
    if (!isSwarmActionName(envelope.action)) {
      throw new Error(
        `unknown swarm action ${JSON.stringify(envelope.action)}; use ${Object.keys(SWARM_ACTION_COMMANDS).join(', ')}`,
      )
    }
    return SWARM_ACTION_COMMANDS[envelope.action].run(ctx, member, rawArgs)
  }
  return BOARD_TOOL_COMMANDS[toolName].run(ctx, member, rawArgs)
}
