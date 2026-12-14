import type { z } from 'zod'
import type { ReadBoardResult } from '@host/board'
import {
  getRoleCapabilities,
  parseMentions,
  SWARM_TOOL_NAMES,
  type SwarmMemberRecord,
  type SwarmToolName,
} from '@shared'
import { createAddFailure } from './add-preflight.ts'
import { shouldWarnUnaddressedPost } from './helpers.ts'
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
import {
  executeChannelAction,
  executeKillMembers,
  executeSwitchModel,
  type CommandRuntime,
} from './swarm-actions.ts'
import { executeAddWorkers } from './worker-spawn.ts'

export type { CommandRuntime }

interface CommandSpec<TArgs> {
  readonly schema: z.ZodType<TArgs>
  readonly mutatesState: boolean
  readonly includeOpenBoard: boolean
  readonly authorize?: (actor: SwarmMemberRecord) => void
  readonly onValidationError?: (reason: string) => Readonly<Record<string, unknown>>
  readonly execute: (
    runtime: CommandRuntime,
    actor: SwarmMemberRecord,
    input: TArgs,
  ) => Promise<Readonly<Record<string, unknown>>> | Readonly<Record<string, unknown>>
}

type AnyCommandSpec = {
  readonly run: (
    runtime: CommandRuntime,
    actor: SwarmMemberRecord,
    rawArgs: Readonly<Record<string, unknown>>,
  ) => Promise<Readonly<Record<string, unknown>>>
}

function defineCommand<TArgs>(spec: CommandSpec<TArgs>): AnyCommandSpec {
  return {
    run: async (runtime, actor, rawArgs) => {
      const parsed = spec.schema.safeParse(rawArgs)
      if (!parsed.success) {
        const reason = formatCommandValidationError(parsed.error)
        if (spec.onValidationError !== undefined) {
          return spec.onValidationError(reason)
        }
        throw new Error(reason)
      }
      spec.authorize?.(actor)
      const payload = await spec.execute(runtime, actor, parsed.data)
      const hasPartialStarted =
        payload['ok'] === false &&
        Array.isArray(payload['started']) &&
        payload['started'].length > 0
      if (payload['ok'] === false && !hasPartialStarted) {
        return payload
      }
      if (spec.mutatesState) {
        runtime.emitStateChanged()
      }
      if (payload['ok'] === false) {
        return payload
      }
      return spec.includeOpenBoard ? { ...payload, open_board: runtime.openBoard() } : payload
    },
  }
}

const SWARM_TOOL_NAME_SET = new Set<string>(SWARM_TOOL_NAMES)

function isToolName(value: string): value is SwarmToolName {
  return SWARM_TOOL_NAME_SET.has(value)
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
    execute: (runtime, _actor, input) => {
      runtime.board.setTitle(input.title)
      return { ok: true, title: runtime.board.title }
    },
  }),

  status: defineCommand({
    schema: SwarmStatusArgsSchema,
    mutatesState: false,
    includeOpenBoard: true,
    execute: (runtime) => ({ ok: true, ...runtime.board.status() }),
  }),

  models: defineCommand({
    schema: SwarmModelsArgsSchema,
    mutatesState: false,
    includeOpenBoard: false,
    execute: async (runtime) => {
      const models = await runtime.adapter.listModels()
      return {
        ok: true,
        models,
        note: 'Leave model unset to use your own model.',
      }
    },
  }),

  add: defineCommand({
    schema: SwarmAddArgsSchema,
    mutatesState: true,
    includeOpenBoard: true,
    onValidationError: (reason) => createAddFailure('invalid_request', reason),
    execute: async (runtime, actor, input) =>
      executeAddWorkers(
        {
          board: runtime.board,
          workspaces: runtime.workspaces,
          adapter: runtime.adapter,
          logger: runtime.logger,
          maxLiveWorkers: runtime.maxLiveWorkers,
          reservedWorkerNames: runtime.reservedWorkerNames,
          artifactDir: runtime.artifactDir,
          openBoard: runtime.openBoard,
          isClosed: runtime.isClosed,
          startMonitorTimer: runtime.startMonitorTimer,
          promptCapabilities: runtime.promptCapabilities,
        },
        actor,
        input,
      ),
  }),

  kill: defineCommand({
    schema: SwarmKillArgsSchema,
    mutatesState: true,
    includeOpenBoard: true,
    execute: executeKillMembers,
  }),

  model: defineCommand({
    schema: SwarmModelArgsSchema,
    mutatesState: true,
    includeOpenBoard: true,
    execute: executeSwitchModel,
  }),

  channel: defineCommand({
    schema: SwarmChannelArgsSchema,
    mutatesState: false,
    includeOpenBoard: true,
    execute: executeChannelAction,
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
    execute: async (runtime, actor, input) => {
      const posted = await runtime.board.append({
        agent: actor.name,
        text: input.text,
        channel: input.channel ?? null,
      })
      const parsed = parseMentions(input.text, {
        roster: runtime.board.memberNames(),
        channels: runtime.board.listChannels().map((ch) => ch.name),
      })
      const warnings = [...posted.warnings]
      if (
        actor.role === 'coordinator' &&
        /^\s*\[done\]/.test(input.text) &&
        parsed.names.length === 0 &&
        !parsed.all
      ) {
        await runtime.lifecycle.finishSwarm(actor, posted.seq)
      } else if (shouldWarnUnaddressedPost(runtime.board, actor, input.text)) {
        warnings.push(
          'No member was @mentioned; @coordinator is parked in mentions mode and will not wake from this post. Post a follow-up mentioning @coordinator (or the next @peer) if someone should act now.',
        )
      }
      return {
        ok: true,
        seq: posted.seq,
        warnings,
        head: runtime.board.head,
      }
    },
  }),

  read_board: defineCommand({
    schema: ReadBoardArgsSchema,
    mutatesState: false,
    includeOpenBoard: true,
    execute: (runtime, actor, input) => {
      if (input.status === true) {
        return { ok: true, status: runtime.board.status() }
      }
      const page: ReadBoardResult = runtime.board.read(actor.name, {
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
    execute: (runtime, actor, input) => {
      const result = runtime.wake.park(actor.name, {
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
  runtime: CommandRuntime,
  memberName: string,
  toolName: string,
  rawArgs: Readonly<Record<string, unknown>>,
): Promise<Readonly<Record<string, unknown>>> {
  if (!isToolName(toolName)) {
    throw new Error(`unknown tool: ${JSON.stringify(toolName)}`)
  }
  const member = runtime.board.member(memberName)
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
        `unknown swarm action ${JSON.stringify(envelope.action)}; use status, models, add, model, kill, title or channel`,
      )
    }
    return SWARM_ACTION_COMMANDS[envelope.action].run(runtime, member, rawArgs)
  }
  return BOARD_TOOL_COMMANDS[toolName].run(runtime, member, rawArgs)
}
