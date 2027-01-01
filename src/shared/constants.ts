export const SWARM_MAX_POST_BYTES = 65536
export const SWARM_DEFAULT_PAGE_BYTES = 32768
export const SWARM_MAX_LIVE_WORKERS_MIN = 1
export const SWARM_MAX_LIVE_WORKERS_MAX = 32
export const SWARM_MAX_LIVE_WORKERS_DEFAULT = 8
export const SWARM_TITLE_MAX_CHARS = 120
export const SWARM_PROMPT_SUGGESTION_MAX_CHARS = 240
export const SWARM_TOPIC_MAX_BYTES = 1024
export const MAX_TURN_BATCH_SIZE = 200

const SAFE_SWARM_ID_PATTERN = /^[a-zA-Z0-9._-]+$/u
const WINDOWS_RESERVED_SWARM_ID_PATTERN = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu

export function isSafeSwarmId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed !== value) return false
  if (trimmed === '.' || trimmed === '..' || trimmed.endsWith('.')) return false
  if (!SAFE_SWARM_ID_PATTERN.test(trimmed)) return false
  return !WINDOWS_RESERVED_SWARM_ID_PATTERN.test(trimmed)
}

export function formatTurnIndexKey(turnNumber: number, openingSeq: number): string {
  return `${String(turnNumber)}:${String(openingSeq)}`
}

export const SWARM_MEMBER_ROLES = ['coordinator', 'worker', 'monitor', 'narrator'] as const
export const SWARM_PUBLIC_ROLES = [
  'coordinator',
  'worker',
  'verifier',
  'monitor',
  'narrator',
] as const
export const SWARM_ADDABLE_ROLES = ['worker', 'verifier', 'monitor', 'narrator'] as const
export const SWARM_MEMBER_DUTIES = ['verifier'] as const
export const SWARM_POST_KINDS = [
  'update',
  'brief',
  'decision',
  'review',
  'blocker',
  'done',
  'stall',
] as const
export const SWARM_MONITOR_MODES = ['off', 'passive', 'active'] as const
export const SWARM_MEMBER_STATES = ['working', 'waiting', 'stopped', 'killed'] as const
export const SWARM_MEMBER_PHASES = [
  'starting',
  'running',
  'waiting',
  'paused',
  'failed',
  'stopped',
  'done',
  'killed',
] as const
export const SWARM_WAKE_MODES = ['working', 'mentions', 'anything'] as const
export const SWARM_WORKSPACE_MODES = ['inherit', 'share', 'branch'] as const
export const SWARM_PROMPT_VARIANTS = ['base', 'coordination', 'sizing'] as const
export const SWARM_PLUGIN_CONFIG_DEFAULTS = {
  enabled: true,
  dataDir: '.swarm-data',
  maxLiveWorkers: SWARM_MAX_LIVE_WORKERS_DEFAULT,
  defaultWorkspaceMode: 'inherit',
  channels: true,
  variant: 'base',
} as const satisfies {
  readonly enabled: boolean
  readonly dataDir: string
  readonly maxLiveWorkers: number
  readonly defaultWorkspaceMode: (typeof SWARM_WORKSPACE_MODES)[number]
  readonly channels: boolean
  readonly variant: (typeof SWARM_PROMPT_VARIANTS)[number]
}
export const SWARM_PRIMARY_COMMAND = 'swarmit'
export const SWARM_TELL_COMMAND = 'tell'
export const SWARM_WORKER_CARD_MAX_REFS = 8
export const SWARM_USER_TELL_PREFIX = '[user] '
export const SWARM_SETTINGS_SUBCOMMAND = 'settings'
export const SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE =
  'SwarmBeat settings opened. On non-GUI hosts, edit the swarmbeat config in your profile cordis.patch.yml.'
export const SWARM_REGISTERED_COMMANDS = [SWARM_PRIMARY_COMMAND] as const
export const SWARM_DISPLAY_COMMANDS = [...SWARM_REGISTERED_COMMANDS, 'agy-swarm'] as const

const REGISTERED_COMMAND_SET = new Set<string>(SWARM_REGISTERED_COMMANDS)

export function isSwarmRegisteredCommand(
  raw: unknown,
): raw is (typeof SWARM_REGISTERED_COMMANDS)[number] {
  return typeof raw === 'string' && REGISTERED_COMMAND_SET.has(raw)
}

export function isSwarmSettingsInvocation(commandName: unknown, rawInput: unknown): boolean {
  return (
    commandName === SWARM_PRIMARY_COMMAND &&
    typeof rawInput === 'string' &&
    rawInput.trim().toLowerCase() === SWARM_SETTINGS_SUBCOMMAND
  )
}

export const SWARM_TOOL_NAMES = [
  'swarm',
  'swarm_thread',
  'swarm_task',
  'post_message',
  'read_board',
  'swarm_wait',
  'stage_artifact',
] as const
export const SWARM_THREAD_OPS = ['set_goal', 'create', 'update', 'list'] as const
export const STAGE_ARTIFACT_KINDS = [
  'image',
  'svg',
  'audio',
  'video',
  'model3d',
  'html',
  'localhost',
  'pdf',
  'markdown',
  'data',
  'mermaid',
  'code',
] as const
export const STAGE_ARTIFACT_SOURCES = ['publish', 'refresh', 'discovery'] as const
export const MEMBER_MANUAL_PAUSE_STATES = ['stopping', 'unconfirmed', 'paused'] as const
export const SWARM_ACTION_NAMES = [
  'status',
  'models',
  'add',
  'model',
  'stop',
  'interrupt',
  'resume',
  'kill',
  'retire',
  'title',
  'channel',
  'task',
  'monitor',
] as const
export const SWARM_CHANNEL_OPS = ['create', 'archive', 'subscribe', 'unsubscribe', 'list'] as const
export const SWARM_ADD_ERROR_CODES = [
  'invalid_request',
  'quota_exceeded',
  'source_unavailable',
  'no_ended_turn',
  'fork_boundary_unsupported',
  'multi_dir_workspace_unsupported',
  'partial_failure',
] as const

export const SWARM_RESERVED_NAMES = ['all', 'coordinator'] as const
export const SWARM_RESERVED_CHANNELS = ['main', 'all', 'here'] as const

export const SWARM_PLACEHOLDER_NAMES = ['mention', 'name'] as const

export const SWARM_SILENT_USER_WAIT_REMINDER =
  '[swarm] swarm_wait ends the turn without sending a visible reply to the user. Answer the user directly and end your turn without calling swarm_wait — ending your turn already parks you on the board.'
export const SWARM_SILENT_USER_WAIT_REMINDER_MARKER = 'swarm_silent_user_wait_reminder'

export const NATIVE_MEMBER_KEYS = [
  'conversation_id',
  'model',
  'role',
  'wake_mode',
  'wait_since',
  'last_read_seq',
  'last_nudged_seq',
  'last_park_blocked_seq',
  'killed',
  'added_by',
  'channels',
  'desired_state',
  'desired_model',
  'applied_model',
  'phase',
] as const

function replaceControlCharsWithSpace(raw: string): string {
  let out = ''
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0
    out += code <= 0x1f || code === 0x7f ? ' ' : ch
  }
  return out
}

export function normalizePromptSuggestionText(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const singleLine = replaceControlCharsWithSpace(raw).replace(/\s+/gu, ' ').trim()
  if (singleLine.length === 0) return undefined
  return Array.from(singleLine).slice(0, SWARM_PROMPT_SUGGESTION_MAX_CHARS).join('').trimEnd()
}
