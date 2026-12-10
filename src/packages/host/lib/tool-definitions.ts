import {
  defineTool,
  type ToolDefinition,
  type ToolOutputDefinition,
  type ToolRunContext,
} from '@deepseek-ai/dsh-tools'
import type { SwarmOrchestrator } from '../../swarm/index.ts'

type OutputJsonValue = Parameters<ToolOutputDefinition['render']>[1]

const GENERIC_JSON_OUTPUT = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: OutputJsonValue) => [
    { type: 'text' as const, text: JSON.stringify(value) },
  ],
}

export const SWARM_DENIED_BUILTIN_TOOLS = [
  'subagent',
  'subagent_fork',
  'send_message',
  'list_agents',
  'interrupt_agent',
  'wait_agent',
  'session_send_message',
  'subagent_list',
  'subagent_message',
  'subagent_interrupt',
  'subagent_wait',
  'team_task_create',
  'team_task_update',
  'team_task_list',
  'team_task_get',
  'team_task_delete',
] as const

export interface MemberToolSet {
  readonly swarm: ToolDefinition
  readonly post_message: ToolDefinition
  readonly read_board: ToolDefinition
  readonly swarm_wait: ToolDefinition
}

export function buildSwarmToolsForMember(
  orchestrator: SwarmOrchestrator,
  memberName: string,
): MemberToolSet {
  const swarm = defineTool({
    name: 'swarm',
    description:
      'Manage the Antigravity native swarm (actions: status, models, add, model, kill, title, channel).',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['status', 'models', 'add', 'model', 'kill', 'title', 'channel'],
        description: 'Swarm action to perform.',
      },
      name: { type: 'string', description: 'Worker or group name.' },
      brief: { type: 'string', description: 'Self-contained worker assignment brief.' },
      n: { type: 'integer', description: 'Count of homogeneous worker copies.' },
      tasks: {
        type: 'array',
        items: { type: 'string' },
        description: 'Per-worker slice targets.',
      },
      fork: {
        type: 'string',
        description: 'Existing member name to fork conversation history from.',
      },
      workspace: {
        type: 'string',
        enum: ['inherit', 'share', 'branch'],
        description: 'Workspace isolation mode.',
      },
      model: { type: 'string', description: 'Target model identifier.' },
      channels: {
        type: 'array',
        items: { type: 'string' },
        description: 'Channels for added worker.',
      },
      title: { type: 'string', description: 'Swarm title (coordinator only).' },
      op: {
        type: 'string',
        enum: ['create', 'archive', 'subscribe', 'unsubscribe', 'list'],
        description: 'Channel operation.',
      },
      channel: { type: 'string', description: 'Target channel name.' },
      topic: { type: 'string', description: 'Channel topic.' },
    },
    output: GENERIC_JSON_OUTPUT,
    execute: async (args) => {
      const result = await orchestrator.executeTool(
        memberName,
        'swarm',
        args as Readonly<Record<string, unknown>>,
      )
      return result as OutputJsonValue
    },
  })

  const postMessage = defineTool({
    name: 'post_message',
    description:
      'Post a message on the swarm board; use @name, @group, @all, or @#channel to wake parked members.',
    parameters: {
      text: { type: 'string', required: true, description: 'Message content.' },
      channel: { type: 'string', description: 'Optional target channel name.' },
    },
    output: GENERIC_JSON_OUTPUT,
    execute: async (args) => {
      const result = await orchestrator.executeTool(
        memberName,
        'post_message',
        args as Readonly<Record<string, unknown>>,
      )
      return result as OutputJsonValue
    },
  })

  const readBoard = defineTool({
    name: 'read_board',
    description: 'Read a bounded page of messages from the swarm board.',
    parameters: {
      since: { type: 'integer', description: 'Read posts strictly after this sequence number.' },
      limit: { type: 'integer', description: 'Maximum posts to return.' },
      seqs: {
        type: 'array',
        items: { type: 'integer' },
        description: 'Specific sequence numbers to fetch.',
      },
      channel: { type: 'string', description: 'Filter by channel name.' },
      status: { type: 'boolean', description: 'Return swarm status snapshot instead of messages.' },
    },
    output: GENERIC_JSON_OUTPUT,
    execute: async (args) => {
      const result = await orchestrator.executeTool(
        memberName,
        'read_board',
        args as Readonly<Record<string, unknown>>,
      )
      return result as OutputJsonValue
    },
  })

  const swarmWait = defineTool({
    name: 'swarm_wait',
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
        description: 'Whether to wake only on mentions/channel posts.',
      },
    },
    output: GENERIC_JSON_OUTPUT,
    execute: async (args, exec: ToolRunContext) => {
      const result = await orchestrator.executeTool(
        memberName,
        'swarm_wait',
        args as Readonly<Record<string, unknown>>,
      )
      if (result['parked'] === true) {
        exec.concludeTurn()
      }
      return result as OutputJsonValue
    },
  })

  return {
    swarm,
    post_message: postMessage,
    read_board: readBoard,
    swarm_wait: swarmWait,
  }
}
