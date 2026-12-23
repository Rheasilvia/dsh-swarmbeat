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
  const out: string[] = []
  for (const item of raw) {
    if (typeof item === 'string') {
      out.push(item)
    } else if (isPlainRecord(item) && typeof item['name'] === 'string') {
      out.push(item['name'])
    }
  }
  return out
}

function toStatusMemberRow(raw: unknown): StatusMemberRow | null {
  if (!isPlainRecord(raw)) return null
  const name = raw['name']
  const state = raw['state']
  if (typeof name !== 'string' || typeof state !== 'string') return null
  const channels = toStringArray(raw['channels'])
  const rawPause = raw['pauseState']
  const pauseSet = new Set<string>(MEMBER_MANUAL_PAUSE_STATES)
  const pauseState =
    typeof rawPause === 'string' && pauseSet.has(rawPause)
      ? (rawPause as MemberManualPauseState)
      : undefined
  return {
    name,
    state,
    ...(typeof raw['paused'] === 'boolean' ? { paused: raw['paused'] } : {}),
    ...(pauseState !== undefined ? { pauseState } : {}),
    ...(typeof raw['parked_on'] === 'string' ? { parked_on: raw['parked_on'] } : {}),
    ...(typeof raw['read'] === 'number' ? { read: raw['read'] } : {}),
    ...(typeof raw['last_post'] === 'string' ? { last_post: raw['last_post'] } : {}),
    ...(typeof raw['last_park_blocked_seq'] === 'number'
      ? { last_park_blocked_seq: raw['last_park_blocked_seq'] }
      : {}),
    ...(typeof raw['unread'] === 'number' ? { unread: raw['unread'] } : {}),
    ...(channels !== undefined ? { channels } : {}),
    ...(typeof raw['node'] === 'string' ? { node: raw['node'] } : {}),
    ...(typeof raw['last_seen'] === 'string' ? { last_seen: raw['last_seen'] } : {}),
  }
}

function toStatusRenderInput(
  raw: Readonly<Record<string, unknown>>,
  fallbackChannels?: unknown,
): SwarmStatusRenderInput | null {
  if (!Array.isArray(raw['members'])) return null
  const members: StatusMemberRow[] = []
  for (const entry of raw['members']) {
    const row = toStatusMemberRow(entry)
    if (row !== null) members.push(row)
  }
  const swarmId =
    typeof raw['swarmId'] === 'string'
      ? raw['swarmId']
      : typeof raw['swarm_id'] === 'string'
        ? raw['swarm_id']
        : undefined
  const channels = toStringArray(raw['channels'] ?? fallbackChannels)
  return {
    ...(typeof raw['title'] === 'string' ? { title: raw['title'] } : {}),
    ...(swarmId !== undefined ? { swarmId } : {}),
    ...(typeof raw['head'] === 'number' ? { head: raw['head'] } : {}),
    ...(typeof raw['tail_from_seq'] === 'number' ? { tail_from_seq: raw['tail_from_seq'] } : {}),
    ...(typeof raw['killedCount'] === 'number' ? { killedCount: raw['killedCount'] } : {}),
    members,
    ...(channels !== undefined ? { channels } : {}),
  }
}

function toOutputJsonValue(value: unknown): OutputJsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (Array.isArray(value)) return value.map((item) => toOutputJsonValue(item))
  if (typeof value === 'object') {
    const out: Record<string, OutputJsonValue> = {}
    for (const [key, entry] of Object.entries(value)) {
      if (entry !== undefined) out[key] = toOutputJsonValue(entry)
    }
    return out
  }
  return typeof value === 'bigint' ? value.toString() : null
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
      includeTaskAction: true,
      includeVerdictAction: publicRole === 'verifier',
      includeMonitorAction: isCoordinator,
      includeRetireAction: isCoordinator,
    }),
    output: createSwarmOutput(channelsEnabled),
    execute: async (args) => toOutputJsonValue(await executeTool(memberName, 'swarm', args)),
  })

  const postMessage = defineTool({
    name: POST_MESSAGE_TOOL,
    description: channelsEnabled
      ? 'Post a message on the swarm board; use @name, @group, @all, or @#channel to notify working members at their next step or wake parked members.'
      : 'Post a message on the swarm board; use @name, @group, or @all to notify working members at their next step or wake parked members.',
    parameters: buildPostMessageParameters(channelsEnabled, canSuggest),
    output: GENERIC_JSON_OUTPUT,
    execute: async (args) => toOutputJsonValue(await executeTool(memberName, 'post_message', args)),
  })

  const readBoard = defineTool({
    name: READ_BOARD_TOOL,
    description: 'Read a bounded page of messages from the swarm board.',
    parameters: buildReadBoardParameters(channelsEnabled),
    output: createReadBoardOutput(channelsEnabled),
    execute: async (args) => toOutputJsonValue(await executeTool(memberName, 'read_board', args)),
  })

  const swarmWait = defineTool({
    name: SWARM_WAIT_TOOL,
    description:
      'Park this agent at zero cost until a matching @mention or board post arrives; fails closed if unread messages exist.',
    parameters: {
      since: {
        type: 'integer',
        required: true,
        description: 'Highest board sequence number already read.',
      },
      mentions_only: {
        type: 'boolean',
        description: channelsEnabled
          ? 'Whether to wake only on mentions/channel posts.'
          : 'Whether to wake only on mentions.',
      },
      ...coordinatorSuggestPromptParam(
        canSuggest,
        'Recommended when parking while workers progress: one concise single-line current-phase prompt (review staged output, decide an open question, or steer an active worker; never deploy/release/merge mid-flight) in the user language (<= 120 chars).',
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
        description:
          'Publish or hot-reload a workspace deliverable (visual/SVG/media/3D/HTML/PDF/Markdown/data/Mermaid) or loopback URL live on Swarm Stage & PiP without posting to the board or waking @coordinator.',
        parameters: {
          path: {
            type: 'string',
            description:
              'Workspace-relative (or workspace-contained absolute) path to a visual, media, 3D, HTML, PDF, Markdown, data (.csv/.tsv/.json), or Mermaid deliverable.',
          },
          url: {
            type: 'string',
            description:
              'Local loopback preview URL (http://localhost:<port>, http://127.0.0.1:<port>, or http://[::1]:<port>).',
          },
          title: {
            type: 'string',
            description: 'Optional display title shown on the Swarm Stage tab.',
          },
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
