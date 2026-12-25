import {
  defineTool,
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
  buildPostMessageParameters,
  buildReadBoardParameters,
  buildSwarmActionParameters,
  coordinatorSuggestPromptParam,
} from './tool-schemas.ts'
import {
  formatMonitorStatusMarkdown,
  formatSwarmStatusMarkdown,
  type StatusMemberRow,
  type SwarmStatusRenderInput,
} from '@host/board'
import type { SwarmToolExecutor } from '@host/swarm'

type OutputJsonValue = Parameters<ToolOutputDefinition['render']>[1]

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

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
    ) {
      continue
    }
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

function toOutputJsonValue(value: unknown): OutputJsonValue {
  return JSON.parse(
    JSON.stringify(value, (_k, v: unknown) =>
      typeof v === 'bigint'
        ? v.toString()
        : typeof v === 'number' && !Number.isFinite(v)
          ? null
          : v,
    ) ?? 'null',
  ) as OutputJsonValue
}

const GENERIC_JSON_OUTPUT = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: OutputJsonValue) => [
    { type: 'text' as const, text: JSON.stringify(value) },
  ],
}

function createStatusMarkdownOutput(options: {
  readonly isStatusCall: (args: Readonly<Record<string, unknown>>) => boolean
  readonly extractStatusInput: (
    value: Readonly<Record<string, unknown>>,
  ) => SwarmStatusRenderInput | null
  readonly formatStatus: (input: SwarmStatusRenderInput) => string
}) {
  return {
    schema: { type: 'json' as const },
    render: (args: unknown, value: OutputJsonValue) => {
      if (isPlainRecord(args) && options.isStatusCall(args) && isPlainRecord(value)) {
        if (typeof value['text'] === 'string') {
          return [{ type: 'text' as const, text: value['text'] }]
        }
        const statusInput = options.extractStatusInput(value)
        if (statusInput !== null) {
          return [{ type: 'text' as const, text: options.formatStatus(statusInput) }]
        }
      }
      return [{ type: 'text' as const, text: JSON.stringify(value) }]
    },
  }
}

function createSwarmOutput(channelsEnabled: boolean) {
  return createStatusMarkdownOutput({
    isStatusCall: (args) => args['action'] === 'status',
    extractStatusInput: (value) => toStatusRenderInput(value),
    formatStatus: (input) => formatSwarmStatusMarkdown(input, { channelsEnabled }),
  })
}

function createReadBoardOutput(channelsEnabled: boolean) {
  return createStatusMarkdownOutput({
    isStatusCall: (args) => args['status'] === true,
    extractStatusInput: (value) => {
      const statusTarget = isPlainRecord(value['status']) ? value['status'] : value
      return toStatusRenderInput(statusTarget, value['channels'])
    },
    formatStatus: (input) => formatMonitorStatusMarkdown(input, { channelsEnabled }),
  })
}

export {
  MONITOR_DENIED_TOOLS,
  NARRATOR_EXTRA_DENIED_TOOLS,
  SWARM_DENIED_BUILTIN_TOOLS,
  VERIFIER_SHELL_DENIED_TOOLS,
  VERIFIER_WRITE_DENIED_TOOLS,
} from './denied-tools.ts'

export type CoreMemberToolName = Exclude<SwarmToolName, 'stage_artifact'>

export type MemberToolSet = Readonly<Record<CoreMemberToolName, ToolDefinition>> & {
  readonly stage_artifact?: ToolDefinition
}

export interface BuildSwarmToolsOptions {
  readonly channels?: boolean
  readonly role?: SwarmMemberRole
  readonly duty?: SwarmMemberDuty
  readonly public_role?: SwarmPublicRole
}

const [SWARM_TOOL, POST_MESSAGE_TOOL, READ_BOARD_TOOL, SWARM_WAIT_TOOL, STAGE_ARTIFACT_TOOL] =
  SWARM_TOOL_NAMES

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
  const restrictedMember =
    publicRole === 'verifier' || publicRole === 'monitor' || publicRole === 'narrator'
  const actionNames = SWARM_ACTION_NAMES.filter((action) => {
    if (!channelsEnabled && action === 'channel') return false
    if (
      !isCoordinator &&
      (action === 'interrupt' ||
        action === 'resume' ||
        action === 'title' ||
        action === 'monitor' ||
        action === 'retire')
    ) {
      return false
    }
    if (!publicCaps.canAddHelpers && (action === 'add' || action === 'kill')) return false
    if (restrictedMember && action === 'channel') return false
    return true
  })

  const swarm = defineTool({
    name: SWARM_TOOL,
    description: `Manage the SwarmBeat session (actions: ${actionNames.join(', ')}).`,
    parameters: buildSwarmActionParameters({
      actionNames,
      isCoordinator,
      channelsEnabled,
      includeVerdictAction: publicRole === 'verifier',
      canOwnTask: publicCaps.canOwnTask,
    }),
    output: createSwarmOutput(channelsEnabled),
    execute: async (args) => toOutputJsonValue(await executeTool(memberName, 'swarm', args)),
  })

  const postMessage = defineTool({
    name: POST_MESSAGE_TOOL,
    description: `Post on the swarm board; mention @name, @group${channelsEnabled ? ', @all, or @#channel' : ', or @all'}.`,
    parameters: buildPostMessageParameters(channelsEnabled, canSuggest),
    output: GENERIC_JSON_OUTPUT,
    execute: async (args) => toOutputJsonValue(await executeTool(memberName, 'post_message', args)),
  })

  const readBoard = defineTool({
    name: READ_BOARD_TOOL,
    description: 'Read messages from the swarm board.',
    parameters: buildReadBoardParameters(channelsEnabled),
    output: createReadBoardOutput(channelsEnabled),
    execute: async (args) => toOutputJsonValue(await executeTool(memberName, 'read_board', args)),
  })

  const swarmWait = defineTool({
    name: SWARM_WAIT_TOOL,
    description: 'Park until a matching board post arrives; blocks if unread mentions exist.',
    parameters: {
      since: { type: 'integer', required: true, description: 'Highest board seq read.' },
      mentions_only: {
        type: 'boolean',
        description: channelsEnabled
          ? 'Wake only on mentions/channel posts.'
          : 'Wake only on mentions.',
      },
      ...coordinatorSuggestPromptParam(
        canSuggest,
        'Concise current-phase user prompt while workers progress (<= 120 chars).',
      ),
    },
    output: GENERIC_JSON_OUTPUT,
    execute: async (args, exec: ToolRunContext) => {
      const result = await executeTool(memberName, 'swarm_wait', args)
      if (result.parked && !('deferred' in result && result.deferred === true)) {
        exec.concludeTurn()
      }
      return toOutputJsonValue(result)
    },
  })

  const stageArtifact = canStage
    ? defineTool({
        name: STAGE_ARTIFACT_TOOL,
        description: 'Stage a workspace deliverable or loopback URL live on Swarm Stage.',
        parameters: {
          path: { type: 'string', description: 'Workspace-contained deliverable path.' },
          url: { type: 'string', description: 'Local loopback preview URL.' },
          title: { type: 'string', description: 'Optional display title.' },
        },
        output: GENERIC_JSON_OUTPUT,
        execute: async (args) =>
          toOutputJsonValue(await executeTool(memberName, 'stage_artifact', args)),
      })
    : undefined

  return {
    swarm,
    post_message: postMessage,
    read_board: readBoard,
    swarm_wait: swarmWait,
    ...(stageArtifact !== undefined ? { stage_artifact: stageArtifact } : {}),
  }
}
