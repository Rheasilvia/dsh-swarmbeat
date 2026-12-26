import { SWARM_TOOL_NAMES, type SwarmToolName } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'

export type ToolCardState = 'preparing' | 'running' | 'stopped' | 'error' | 'ok'

interface ToolCardDescriptor {
  readonly titleKey: SwarmLocaleKey
  readonly summarizeArgs: (args: Readonly<Record<string, unknown>>) => string
}

const SWARM_TOOL_SET = new Set<string>(SWARM_TOOL_NAMES)

const TOOL_STATE_LOCALE_KEYS: Readonly<Record<ToolCardState, SwarmLocaleKey>> = {
  preparing: 'chat.tool.preparing',
  running: 'chat.tool.running',
  stopped: 'chat.tool.stopped',
  error: 'chat.tool.error',
  ok: 'chat.tool.ok',
}

function summarizeSince(args: Readonly<Record<string, unknown>>): string {
  const since = args['since']
  return typeof since === 'number' ? `since #${String(since)}` : ''
}

const TOOL_CARD_DESCRIPTORS: Readonly<Record<SwarmToolName, ToolCardDescriptor>> = {
  swarm: {
    titleKey: 'chat.tool.swarm',
    summarizeArgs: (args) => {
      const action = typeof args['action'] === 'string' ? args['action'] : ''
      const name = typeof args['name'] === 'string' ? args['name'] : ''
      const title = typeof args['title'] === 'string' ? args['title'] : ''
      if (name.length > 0) return `${action} @${name}`
      if (title.length > 0) return `${action} · ${title}`
      return action
    },
  },
  swarm_thread: {
    titleKey: 'chat.tool.swarmThread',
    summarizeArgs: (args) => {
      const action = typeof args['action'] === 'string' ? args['action'] : ''
      const title = typeof args['title'] === 'string' ? args['title'] : ''
      const id = typeof args['id'] === 'string' ? args['id'] : ''
      const target = title.length > 0 ? title : id
      return target.length > 0 ? `${action} · ${target}` : action
    },
  },
  swarm_task: {
    titleKey: 'chat.tool.swarmTask',
    summarizeArgs: (args) => {
      const action = typeof args['action'] === 'string' ? args['action'] : ''
      const title = typeof args['title'] === 'string' ? args['title'] : ''
      const taskId = typeof args['task_id'] === 'string' ? args['task_id'] : ''
      const target = title.length > 0 ? title : taskId
      return target.length > 0 ? `${action} · ${target}` : action
    },
  },
  post_message: {
    titleKey: 'chat.tool.postMessage',
    summarizeArgs: (args) => {
      const text = typeof args['text'] === 'string' ? args['text'].replace(/\s+/gu, ' ').trim() : ''
      return text.length > 72 ? `${text.slice(0, 71)}…` : text
    },
  },
  read_board: {
    titleKey: 'chat.tool.readBoard',
    summarizeArgs: summarizeSince,
  },
  swarm_wait: {
    titleKey: 'chat.tool.swarmWait',
    summarizeArgs: summarizeSince,
  },
  stage_artifact: {
    titleKey: 'chat.tool.stageArtifact',
    summarizeArgs: (args) => {
      const title = typeof args['title'] === 'string' ? args['title'].trim() : ''
      const target =
        typeof args['path'] === 'string'
          ? args['path'].trim()
          : typeof args['url'] === 'string'
            ? args['url'].trim()
            : ''
      const text =
        title.length > 0 && target.length > 0
          ? `${title} · ${target}`
          : title.length > 0
            ? title
            : target
      return text.length > 72 ? `${text.slice(0, 71)}…` : text
    },
  },
}

function safeParseArgs(raw: string | undefined): Readonly<Record<string, unknown>> | null {
  if (raw === undefined || raw.trim().length === 0) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Readonly<Record<string, unknown>>)
      : null
  } catch {
    return null
  }
}

function isSwarmToolName(name: string): name is SwarmToolName {
  return SWARM_TOOL_SET.has(name)
}

export function shouldRenderSwarmCommandCard(node: {
  readonly args: string | null
  readonly outcome: { readonly kind: 'success' | 'error'; readonly text?: string } | null
}): boolean {
  if (node.outcome?.kind === 'error') return true
  return (node.args?.trim() ?? '').length === 0
}

export function resolveToolTitleKey(toolName: string): SwarmLocaleKey {
  return isSwarmToolName(toolName) ? TOOL_CARD_DESCRIPTORS[toolName].titleKey : 'section.title'
}

export function resolveToolStateKey(state: ToolCardState): SwarmLocaleKey {
  return TOOL_STATE_LOCALE_KEYS[state]
}

export function summarizeToolCardArgs(toolName: string, raw: string | undefined): string {
  const args = safeParseArgs(raw)
  if (args === null) return raw?.trim().slice(0, 80) ?? ''
  if (!isSwarmToolName(toolName)) return ''
  return TOOL_CARD_DESCRIPTORS[toolName].summarizeArgs(args)
}
