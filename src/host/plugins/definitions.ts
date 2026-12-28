import {
  defineTool,
  type ParameterSchemaSpec,
  type ToolDefinition,
  type ToolOutputDefinition,
  type ToolRunContext,
} from '@deepseek-ai/dsh-tools'
import {
  getPublicRoleCapabilities,
  getRoleCapabilities,
  isCoordinatorMember,
  MEMBER_MANUAL_PAUSE_STATES,
  resolvePublicRole,
  SWARM_ACTION_NAMES,
  SWARM_TOOL_NAMES,
  type MemberManualPauseState,
  type SwarmMemberDuty,
  type SwarmMemberRole,
  type SwarmPublicRole,
  type SwarmToolName,
} from '@shared'
import {
  projectPostMessageToolSchema,
  projectReadBoardToolSchema,
  projectStageArtifactToolSchema,
  projectSwarmTaskToolSchema,
  projectSwarmThreadToolSchema,
  projectSwarmToolSchema,
  projectSwarmWaitToolSchema,
  type ProjectedToolSchema,
} from '@host/agent'
import {
  formatMonitorStatusMarkdown,
  formatSwarmStatusMarkdown,
  type StatusMemberRow,
  type SwarmStatusRenderInput,
} from '@host/board'
import type { SwarmToolExecutor } from '@host/swarm'

type OutputJsonValue = Parameters<ToolOutputDefinition['render']>[1]

const isPlainRecord = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function toStringArray(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  return raw.flatMap((item) =>
    typeof item === 'string'
      ? [item]
      : isPlainRecord(item) && typeof item['name'] === 'string'
        ? [item['name']]
        : [],
  )
}

const PAUSE_STATE_SET = new Set<string>(MEMBER_MANUAL_PAUSE_STATES)

function toStatusRenderInput(
  raw: Readonly<Record<string, unknown>>,
  fallbackChannels?: unknown,
): SwarmStatusRenderInput | null {
  if (!Array.isArray(raw['members'])) return null
  const members: StatusMemberRow[] = []
  for (const entry of raw['members']) {
    if (
      !isPlainRecord(entry) ||
      typeof entry['name'] !== 'string' ||
      typeof entry['state'] !== 'string'
    )
      continue
    const { pauseState: rawPause, channels: rawChannels, ...rest } = entry
    const pauseState =
      typeof rawPause === 'string' && PAUSE_STATE_SET.has(rawPause)
        ? (rawPause as MemberManualPauseState)
        : undefined
    const channels = toStringArray(rawChannels)
    members.push({
      ...(rest as unknown as StatusMemberRow),
      name: entry['name'],
      state: entry['state'],
      ...(pauseState !== undefined ? { pauseState } : {}),
      ...(channels !== undefined ? { channels } : {}),
    })
  }
  const swarmId =
    typeof raw['swarmId'] === 'string'
      ? raw['swarmId']
      : typeof raw['swarm_id'] === 'string'
        ? raw['swarm_id']
        : undefined
  const { channels: rawTopChannels, ...rawRest } = raw
  const channels = toStringArray(rawTopChannels ?? fallbackChannels)
  return {
    ...(rawRest as unknown as SwarmStatusRenderInput),
    ...(swarmId !== undefined ? { swarmId } : {}),
    members,
    ...(channels !== undefined ? { channels } : {}),
  }
}

const toOutputJsonValue = (value: unknown): OutputJsonValue =>
  JSON.parse(
    JSON.stringify(value, (_k, v: unknown) =>
      typeof v === 'bigint'
        ? v.toString()
        : typeof v === 'number' && !Number.isFinite(v)
          ? null
          : v,
    ) ?? 'null',
  ) as OutputJsonValue

const GENERIC_JSON_OUTPUT = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: OutputJsonValue) => [
    { type: 'text' as const, text: JSON.stringify(value) },
  ],
}

function createStatusMarkdownOutput(
  isStatusCall: (args: Readonly<Record<string, unknown>>) => boolean,
  extractStatusInput: (value: Readonly<Record<string, unknown>>) => SwarmStatusRenderInput | null,
  formatStatus: (input: SwarmStatusRenderInput) => string,
) {
  return {
    schema: { type: 'json' as const },
    render: (args: unknown, value: OutputJsonValue) => {
      if (isPlainRecord(args) && isStatusCall(args) && isPlainRecord(value)) {
        if (typeof value['text'] === 'string')
          return [{ type: 'text' as const, text: value['text'] }]
        const statusInput = extractStatusInput(value)
        if (statusInput !== null)
          return [{ type: 'text' as const, text: formatStatus(statusInput) }]
      }
      return [{ type: 'text' as const, text: JSON.stringify(value) }]
    },
  }
}

export {
  MONITOR_DENIED_TOOLS,
  NARRATOR_EXTRA_DENIED_TOOLS,
  SWARM_DENIED_BUILTIN_TOOLS,
  VERIFIER_SHELL_DENIED_TOOLS,
  VERIFIER_WRITE_DENIED_TOOLS,
} from './denied.ts'

export type CoreMemberToolName = 'swarm' | 'post_message' | 'read_board' | 'swarm_wait'

export type MemberToolSet = Readonly<Record<CoreMemberToolName, ToolDefinition>> & {
  readonly swarm_thread?: ToolDefinition
  readonly swarm_task?: ToolDefinition
  readonly stage_artifact?: ToolDefinition
}

export interface BuildSwarmToolsOptions {
  readonly channels?: boolean
  readonly role?: SwarmMemberRole
  readonly duty?: SwarmMemberDuty
  readonly public_role?: SwarmPublicRole
}

const [
  SWARM_TOOL,
  SWARM_THREAD_TOOL,
  SWARM_TASK_TOOL,
  POST_MESSAGE_TOOL,
  READ_BOARD_TOOL,
  SWARM_WAIT_TOOL,
  STAGE_ARTIFACT_TOOL,
] = SWARM_TOOL_NAMES

export function buildSwarmToolsForMember(
  executeTool: SwarmToolExecutor,
  memberName: string,
  options: BuildSwarmToolsOptions = {},
): MemberToolSet {
  const role =
    options.role ?? (memberName.toLowerCase() === 'coordinator' ? 'coordinator' : undefined)
  const member = {
    name: memberName,
    ...(role !== undefined ? { role } : {}),
    ...(options.duty !== undefined ? { duty: options.duty } : {}),
    ...(options.public_role !== undefined ? { public_role: options.public_role } : {}),
  }
  const capabilities = getRoleCapabilities(member)
  const publicCaps = getPublicRoleCapabilities(member)
  const publicRole = resolvePublicRole(member)
  const isCoordinator = isCoordinatorMember(member)
  const channelsEnabled = options.channels !== false
  const canStage = capabilities.canStageArtifact
  const canSuggest = capabilities.canSuggestPrompt
  const restricted =
    publicRole === 'verifier' || publicRole === 'monitor' || publicRole === 'narrator'
  const actionNames = SWARM_ACTION_NAMES.filter(
    (a) =>
      a !== 'task' &&
      (channelsEnabled || a !== 'channel') &&
      (isCoordinator || !['interrupt', 'resume', 'title', 'monitor', 'retire'].includes(a)) &&
      (publicCaps.canAddHelpers || (a !== 'add' && a !== 'kill')) &&
      (!restricted || a !== 'channel'),
  )

  const makeTool = (
    name: SwarmToolName,
    schema: ProjectedToolSchema,
    output: typeof GENERIC_JSON_OUTPUT = GENERIC_JSON_OUTPUT,
  ) =>
    defineTool({
      name,
      description: schema.description,
      parameters: schema.parameters as unknown as ParameterSchemaSpec,
      output,
      execute: async (args) => toOutputJsonValue(await executeTool(memberName, name, args)),
    })

  const swarm = makeTool(
    SWARM_TOOL,
    projectSwarmToolSchema({ actionNames, isCoordinator, channelsEnabled }),
    createStatusMarkdownOutput(
      (a) => a['action'] === 'status',
      (v) => toStatusRenderInput(v),
      (i) => formatSwarmStatusMarkdown(i, { channelsEnabled }),
    ),
  )

  const swarmThread = isCoordinator
    ? makeTool(SWARM_THREAD_TOOL, projectSwarmThreadToolSchema())
    : undefined

  const swarmTask =
    publicRole !== 'monitor'
      ? makeTool(SWARM_TASK_TOOL, projectSwarmTaskToolSchema(publicRole))
      : undefined

  const postMessage = makeTool(
    POST_MESSAGE_TOOL,
    projectPostMessageToolSchema({ channelsEnabled, canSuggest, isCoordinator }),
  )

  const readBoard = makeTool(
    READ_BOARD_TOOL,
    projectReadBoardToolSchema(channelsEnabled),
    createStatusMarkdownOutput(
      (a) => a['status'] === true,
      (v) => toStatusRenderInput(isPlainRecord(v['status']) ? v['status'] : v, v['channels']),
      (i) => formatMonitorStatusMarkdown(i, { channelsEnabled }),
    ),
  )

  const waitSchema = projectSwarmWaitToolSchema(channelsEnabled, canSuggest)
  const swarmWait = defineTool({
    name: SWARM_WAIT_TOOL,
    description: waitSchema.description,
    parameters: waitSchema.parameters as unknown as ParameterSchemaSpec,
    output: GENERIC_JSON_OUTPUT,
    execute: async (args, exec: ToolRunContext) => {
      const result = await executeTool(memberName, 'swarm_wait', args)
      if (result.parked && !('deferred' in result && result.deferred === true)) exec.concludeTurn()
      return toOutputJsonValue(result)
    },
  })

  const stageArtifact = canStage
    ? makeTool(STAGE_ARTIFACT_TOOL, projectStageArtifactToolSchema())
    : undefined

  return {
    swarm,
    ...(swarmThread !== undefined ? { swarm_thread: swarmThread } : {}),
    ...(swarmTask !== undefined ? { swarm_task: swarmTask } : {}),
    post_message: postMessage,
    read_board: readBoard,
    swarm_wait: swarmWait,
    ...(stageArtifact !== undefined ? { stage_artifact: stageArtifact } : {}),
  }
}
