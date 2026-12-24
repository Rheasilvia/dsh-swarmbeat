import { resolve } from 'node:path'
import {
  isLegacyInactiveStatus,
  MemberManualPauseSchema,
  normalizeLegacyMemberRole,
  normalizeMemberPhase,
  normalizeMemberStatus,
  parseCanonicalMemberRole,
  resolvePublicRole,
  type NativeMemberRecord,
  type NativeMembersFile,
  type RuntimeMemberRecord,
  type RuntimeStateFile,
  type SwarmMonitorMode,
  type SwarmPromptSuggestionView,
  type SwarmStallAlert,
} from '@shared'
import { nowIso, readJson } from './fs-store.ts'
import { parseRuntimeWorkspaces, type AddMemberInput, type MutableMemberRecord } from './types.ts'

function readNonEmptyPath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function readMemberWorkspacePath(member: unknown, requireInheritKind: boolean): string | undefined {
  if (typeof member !== 'object' || member === null) return undefined
  const ws = 'workspace' in member ? member.workspace : undefined
  if (typeof ws !== 'object' || ws === null) return undefined
  const kind = 'kind' in ws ? ws.kind : undefined
  if (requireInheritKind && kind !== 'inherit') return undefined
  if (!requireInheritKind && kind !== undefined && kind !== 'inherit') return undefined
  return 'path' in ws ? readNonEmptyPath(ws.path) : undefined
}

function resolvePersistedWorkspaceRoot(runtimeFile: string): string | undefined {
  const raw = readJson<unknown>(runtimeFile, null)
  if (typeof raw !== 'object' || raw === null) return undefined
  const topLevel = 'workspace_root' in raw ? readNonEmptyPath(raw.workspace_root) : undefined
  if (topLevel !== undefined) return topLevel
  const members = 'members' in raw ? raw.members : undefined
  if (typeof members !== 'object' || members === null) return undefined
  for (const [name, entry] of Object.entries(members)) {
    if (name.toLowerCase() === 'coordinator') {
      const coordPath = readMemberWorkspacePath(entry, false)
      if (coordPath !== undefined) return coordPath
    }
  }
  for (const entry of Object.values(members)) {
    const inheritPath = readMemberWorkspacePath(entry, true)
    if (inheritPath !== undefined) return inheritPath
  }
  return undefined
}

export function resolveBoardWorkspaceRoot(
  runtimeFile: string,
  workspaceRoot?: string,
  fallbackWorkspaceRoot?: string,
  readOnly = false,
): string {
  const explicit = workspaceRoot !== undefined ? readNonEmptyPath(workspaceRoot) : undefined
  if (explicit !== undefined) return resolve(explicit)
  const persisted = resolvePersistedWorkspaceRoot(runtimeFile)
  if (persisted !== undefined) return resolve(persisted)
  const fallback =
    fallbackWorkspaceRoot !== undefined ? readNonEmptyPath(fallbackWorkspaceRoot) : undefined
  if (fallback !== undefined) return resolve(fallback)
  return readOnly ? '' : resolve(process.cwd())
}

export function pickNativeMember(member: MutableMemberRecord): NativeMemberRecord {
  return {
    conversation_id: member.conversation_id ?? null,
    model: member.model,
    role: parseCanonicalMemberRole(member.role),
    wake_mode: member.wake_mode,
    wait_since: Number(member.wait_since) || 0,
    last_read_seq: Number(member.last_read_seq) || 0,
    last_nudged_seq: Number(member.last_nudged_seq) || 0,
    last_park_blocked_seq: Number(member.last_park_blocked_seq) || 0,
    killed: Boolean(member.killed),
    added_by: member.added_by ?? null,
    channels: [...member.channels],
    desired_state: member.desired_state,
    desired_model: member.desired_model,
    applied_model: member.applied_model,
    phase: member.phase,
  }
}

export function pickRuntimeMember(member: MutableMemberRecord): RuntimeMemberRecord {
  return {
    status: member.status,
    paused: Boolean(member.paused),
    finished: Boolean(member.finished),
    fork_of: member.fork_of ?? null,
    workspace: member.workspace ?? null,
    ...(member.workspaces !== undefined ? { workspaces: [...member.workspaces] } : {}),
    boardToolsUnlocked: Boolean(member.boardToolsUnlocked),
    ...(member.manual_pause ? { manual_pause: member.manual_pause } : {}),
    ...(member.notified_seqs?.length ? { notified_seqs: member.notified_seqs } : {}),
    step_count: Number(member.step_count) || 0,
    created_at: member.created_at,
    updated_at: member.updated_at,
    ...(member.dsh_subagent_name !== undefined
      ? { dsh_subagent_name: member.dsh_subagent_name }
      : {}),
    ...(member.dsh_session_id !== undefined ? { dsh_session_id: member.dsh_session_id } : {}),
    ...(member.dsh_last_turn_end !== undefined
      ? { dsh_last_turn_end: member.dsh_last_turn_end }
      : {}),
    ...(member.board_tools_unlock_pending === true ? { board_tools_unlock_pending: true } : {}),
    ...(member.duty !== undefined ? { duty: member.duty } : {}),
    ...(member.public_role !== undefined ? { public_role: member.public_role } : {}),
    ...(member.confinement !== undefined ? { confinement: member.confinement } : {}),
    ...(member.legacy_role_origin !== undefined
      ? { legacy_role_origin: member.legacy_role_origin }
      : {}),
    ...(member.retired === true ? { retired: true } : {}),
    ...(member.retired_at !== undefined ? { retired_at: member.retired_at } : {}),
    ...(member.retired_seq !== undefined ? { retired_seq: member.retired_seq } : {}),
  }
}

export function buildRuntimeStatePayload(params: {
  readonly swarmId: string
  readonly workspaceRoot: string
  readonly createdAt: string
  readonly finished: boolean
  readonly membersMap: ReadonlyMap<string, MutableMemberRecord>
  readonly promptSuggestion: SwarmPromptSuggestionView | null
  readonly monitorMode?: SwarmMonitorMode | undefined
  readonly monitorModeExplicit: boolean
  readonly monitorThresholdMs?: number | undefined
  readonly stallAlert: SwarmStallAlert | null
}): RuntimeStateFile {
  const members: Record<string, RuntimeMemberRecord> = {}
  let hasV2 =
    params.monitorModeExplicit ||
    params.monitorMode !== undefined ||
    params.monitorThresholdMs !== undefined ||
    params.stallAlert !== null
  for (const [name, member] of params.membersMap.entries()) {
    members[name] = pickRuntimeMember(member)
    if (
      member.duty !== undefined ||
      member.public_role !== undefined ||
      member.confinement !== undefined ||
      member.legacy_role_origin !== undefined ||
      member.retired === true
    ) {
      hasV2 = true
    }
  }
  if (hasV2) {
    for (const [name, member] of params.membersMap.entries()) {
      const publicRole = member.public_role ?? resolvePublicRole(member)
      members[name] = {
        ...members[name]!,
        public_role: publicRole,
        ...(publicRole === 'verifier' ? { duty: 'verifier' as const } : {}),
      }
    }
  }
  return {
    ...(hasV2 ? { format_version: 2 } : {}),
    swarm_id: params.swarmId,
    workspace_root: params.workspaceRoot,
    created_at: params.createdAt,
    finished: params.finished,
    members,
    ...(params.promptSuggestion !== null ? { prompt_suggestion: params.promptSuggestion } : {}),
    ...(params.monitorMode !== undefined ? { monitor_mode: params.monitorMode } : {}),
    ...(params.monitorModeExplicit ? { monitor_mode_explicit: true } : {}),
    ...(params.monitorThresholdMs !== undefined
      ? { monitor_threshold_ms: params.monitorThresholdMs }
      : {}),
    ...(params.stallAlert !== null ? { stall_alert: params.stallAlert } : {}),
  }
}

export function buildCreatedMemberRecord(
  input: AddMemberInput,
  workspaceRoot: string,
): MutableMemberRecord {
  const lower = input.name.toLowerCase()
  const now = nowIso()
  return {
    name: lower,
    role: input.role !== undefined ? parseCanonicalMemberRole(input.role) : 'worker',
    conversation_id: input.conversation_id ?? null,
    model: input.model ?? '',
    desired_state: input.desired_state ?? '',
    desired_model: input.desired_model ?? '',
    applied_model: input.applied_model ?? input.model ?? '',
    phase: input.phase ?? 'starting',
    wake_mode: input.wake_mode ?? 'mentions',
    wait_since: input.wait_since ?? 0,
    last_read_seq: input.last_read_seq ?? 0,
    last_nudged_seq: input.last_nudged_seq ?? 0,
    last_park_blocked_seq: input.last_park_blocked_seq ?? 0,
    killed: input.killed ?? false,
    channels: input.channels !== undefined ? [...input.channels] : [],
    added_by: input.added_by ?? null,
    status: input.status ?? 'starting',
    paused: input.paused ?? false,
    finished: input.finished ?? false,
    workspace: input.workspace ?? { kind: 'inherit', path: workspaceRoot, owned: false },
    ...(input.workspaces !== undefined ? { workspaces: [...input.workspaces] } : {}),
    fork_of: input.fork_of ?? null,
    boardToolsUnlocked: input.boardToolsUnlocked ?? false,
    step_count: input.step_count ?? 0,
    created_at: now,
    updated_at: now,
    ...(input.dsh_subagent_name !== undefined
      ? { dsh_subagent_name: input.dsh_subagent_name }
      : {}),
    ...(input.dsh_session_id !== undefined ? { dsh_session_id: input.dsh_session_id } : {}),
    ...(input.duty !== undefined ? { duty: input.duty } : {}),
    ...(input.public_role !== undefined ? { public_role: input.public_role } : {}),
    ...(input.confinement !== undefined ? { confinement: input.confinement } : {}),
    ...(input.legacy_role_origin !== undefined
      ? { legacy_role_origin: input.legacy_role_origin }
      : {}),
  }
}

export function hydrateMembersMap(
  target: Map<string, MutableMemberRecord>,
  diskRoster: NativeMembersFile,
  diskRuntime: RuntimeStateFile,
  workspaceRoot: string,
  legacyVerifierNames?: ReadonlySet<string>,
): void {
  const allNames = new Set<string>([
    ...Object.keys(diskRoster.members),
    ...Object.keys(diskRuntime.members),
  ])
  for (const rawName of allNames) {
    const lower = rawName.toLowerCase()
    const nat = diskRoster.members[rawName]
    const rt = diskRuntime.members[rawName]
    const turnEnd = rt?.dsh_last_turn_end
    const pause = MemberManualPauseSchema.safeParse(rt?.manual_pause)
    const runtimeWorkspaces = parseRuntimeWorkspaces(rt?.workspaces)
    const legacyVerifier =
      rt?.legacy_role_origin === 'verifier' || legacyVerifierNames?.has(lower) === true
    const now = nowIso()
    target.set(lower, {
      name: lower,
      conversation_id: nat?.conversation_id ?? null,
      model: nat?.model ?? '',
      role: normalizeLegacyMemberRole(nat?.role),
      wake_mode: nat?.wake_mode ?? 'mentions',
      wait_since: Number(nat?.wait_since) || 0,
      last_read_seq: Number(nat?.last_read_seq) || 0,
      last_nudged_seq: Number(nat?.last_nudged_seq) || 0,
      last_park_blocked_seq: Number(nat?.last_park_blocked_seq) || 0,
      killed: Boolean(nat?.killed),
      added_by: nat?.added_by ?? null,
      channels: Array.isArray(nat?.channels)
        ? nat.channels.filter((item): item is string => typeof item === 'string')
        : [],
      desired_state: nat?.desired_state ?? '',
      desired_model: nat?.desired_model ?? '',
      applied_model: nat?.applied_model ?? '',
      phase:
        !nat?.killed && isLegacyInactiveStatus(rt?.status)
          ? 'failed'
          : normalizeMemberPhase(nat?.phase),
      status: normalizeMemberStatus(rt?.status),
      paused: pause.success || Boolean(rt?.paused),
      ...(pause.success ? { manual_pause: pause.data } : {}),
      finished: Boolean(rt?.finished),
      fork_of: rt?.fork_of ?? null,
      workspace: rt?.workspace ?? { kind: 'inherit', path: workspaceRoot, owned: false },
      ...(runtimeWorkspaces !== undefined ? { workspaces: runtimeWorkspaces } : {}),
      boardToolsUnlocked: Boolean(rt?.boardToolsUnlocked),
      ...(Array.isArray(rt?.notified_seqs)
        ? {
            notified_seqs: rt.notified_seqs.filter(
              (seq: unknown): seq is number =>
                typeof seq === 'number' && Number.isSafeInteger(seq) && seq > 0,
            ),
          }
        : {}),
      step_count: Number(rt?.step_count) || 0,
      created_at: rt?.created_at ?? now,
      updated_at: rt?.updated_at ?? now,
      ...(rt?.dsh_subagent_name !== undefined ? { dsh_subagent_name: rt.dsh_subagent_name } : {}),
      ...(rt?.dsh_session_id !== undefined ? { dsh_session_id: rt.dsh_session_id } : {}),
      ...(turnEnd !== undefined
        ? { dsh_last_turn_end: Number.isSafeInteger(turnEnd) && turnEnd >= 0 ? turnEnd : -1 }
        : {}),
      ...(rt?.board_tools_unlock_pending === true ? { board_tools_unlock_pending: true } : {}),
      ...(rt?.duty !== undefined ? { duty: rt.duty } : {}),
      ...(rt?.public_role !== undefined ? { public_role: rt.public_role } : {}),
      ...(rt?.confinement !== undefined ? { confinement: rt.confinement } : {}),
      ...(rt?.legacy_role_origin !== undefined
        ? { legacy_role_origin: rt.legacy_role_origin }
        : legacyVerifier
          ? { legacy_role_origin: 'verifier' as const }
          : {}),
      ...(rt?.retired === true ? { retired: true } : {}),
      ...(rt?.retired_at !== undefined ? { retired_at: rt.retired_at } : {}),
      ...(rt?.retired_seq !== undefined ? { retired_seq: rt.retired_seq } : {}),
    })
  }
}
