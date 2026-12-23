import { resolve } from 'node:path'
import {
  isLegacyInactiveStatus,
  MemberManualPauseSchema,
  normalizeLegacyMemberRole,
  normalizeMemberPhase,
  normalizeMemberStatus,
  parseCanonicalMemberRole,
  type NativeMemberRecord,
  type NativeMembersFile,
  type RuntimeMemberRecord,
  type RuntimeStateFile,
} from '@shared'
import { nowIso, readJson } from './fs-store.ts'
import { parseRuntimeWorkspaces, type MutableMemberRecord } from './types.ts'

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
