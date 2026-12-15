export const SWARM_MAX_POST_BYTES = 65536
export const SWARM_DEFAULT_PAGE_BYTES = 32768
export const SWARM_MAX_LIVE_WORKERS_DEFAULT = 16
export const SWARM_TITLE_MAX_CHARS = 120
export const SWARM_TOPIC_MAX_CHARS = 200

export const SWARM_MEMBER_ROLES = [
  'coordinator',
  'worker',
  'verifier',
  'monitor',
  'narrator',
] as const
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
export const SWARM_TOOL_NAMES = ['swarm', 'post_message', 'read_board', 'swarm_wait'] as const
export const SWARM_ACTION_NAMES = [
  'status',
  'models',
  'add',
  'model',
  'kill',
  'title',
  'channel',
] as const
export const SWARM_CHANNEL_OPS = ['create', 'archive', 'subscribe', 'unsubscribe', 'list'] as const
export const SWARM_ADD_ERROR_CODES = [
  'invalid_request',
  'quota_exceeded',
  'source_unavailable',
  'no_ended_turn',
  'fork_boundary_unsupported',
  'partial_failure',
] as const

export const SWARM_RESERVED_NAMES = ['all', 'coordinator'] as const
export const SWARM_RESERVED_CHANNELS = ['main', 'all', 'here'] as const

export const SWARM_PLACEHOLDER_NAMES = [
  'mention',
  'name',
  'member',
  'members',
  'channel',
  'channels',
  'agent',
  'agents',
  'worker',
  'workers',
  'someone',
  'somebody',
  'user',
  'team',
  'group',
  'prefix',
] as const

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
