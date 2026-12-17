import {
  applyMemberLifecycleTransition,
  isLegacyInactiveStatus,
  normalizeLegacyMemberRole,
  normalizeMemberPhase,
  normalizeMemberStatus,
  parseCanonicalMemberRole,
  SWARM_TITLE_MAX_CHARS,
  type MemberLifecycleTransition,
  type MemberTransitionResult,
  type NativeMemberRecord,
  type NativeMembersFile,
  type RuntimeMemberRecord,
  type RuntimeStateFile,
  type SwarmMemberRecord,
} from '@shared'
import { writeJsonAtomic } from '@host/platform'
import { nowIso, readJson } from './fs-store.ts'
import { recoverRosterOnMount, type MountRecoveryReport } from './recovery.ts'
import {
  NATIVE_KEY_SET,
  parseRuntimeWorkspaces,
  type AddMemberInput,
  type BoardRosterOptions,
  type MemberMetadataPatch,
  type MutableMemberRecord,
} from './types.ts'

function pickNativeMember(member: MutableMemberRecord): NativeMemberRecord {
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

function pickRuntimeMember(member: MutableMemberRecord): RuntimeMemberRecord {
  return {
    status: member.status,
    paused: Boolean(member.paused),
    finished: Boolean(member.finished),
    fork_of: member.fork_of ?? null,
    workspace: member.workspace ?? null,
    ...(member.workspaces !== undefined ? { workspaces: [...member.workspaces] } : {}),
    boardToolsUnlocked: Boolean(member.boardToolsUnlocked),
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
  }
}

export class BoardRoster {
  readonly swarmId: string
  readonly workspaceRoot: string
  readonly membersFile: string
  readonly runtimeFile: string
  readonly createdAt: string
  readonly membersMap = new Map<string, MutableMemberRecord>()
  readonly mountRecovery: MountRecoveryReport

  private titleValue: string
  private finishedFlag: boolean
  private readonly onChange: () => void

  constructor(options: BoardRosterOptions) {
    this.swarmId = options.swarmId
    this.workspaceRoot = options.workspaceRoot
    this.membersFile = options.membersFile
    this.runtimeFile = options.runtimeFile
    this.onChange = options.onChange

    const diskRoster = readJson<NativeMembersFile>(options.membersFile, { title: '', members: {} })
    const diskRuntime = readJson<RuntimeStateFile>(options.runtimeFile, {
      swarm_id: options.swarmId,
      created_at: nowIso(),
      finished: false,
      members: {},
    })

    this.titleValue = diskRoster.title
    this.createdAt = diskRuntime.created_at
    this.finishedFlag = Boolean(diskRuntime.finished)
    this.hydrateMembersFromDisk(diskRoster, diskRuntime)
    this.mountRecovery = recoverRosterOnMount(this.membersMap, this.finishedFlag, {
      enabled: options.recoverOnMount === true,
      ...(options.liveMemberStates !== undefined
        ? { liveMemberStates: options.liveMemberStates }
        : {}),
    })
    if (this.mountRecovery.mutated) {
      this.persistAll()
    }
  }

  get title(): string {
    return this.titleValue
  }

  get finished(): boolean {
    return this.finishedFlag
  }

  setTitle(title: string): void {
    this.titleValue = title.slice(0, SWARM_TITLE_MAX_CHARS)
    this.persistMembers()
    this.onChange()
  }

  setFinished(finished = true): void {
    this.finishedFlag = finished
    this.persistRuntime()
    this.onChange()
  }

  private persistMembers(): void {
    const members: Record<string, NativeMemberRecord> = {}
    for (const [name, member] of this.membersMap.entries()) {
      members[name] = pickNativeMember(member)
    }
    const payload: NativeMembersFile = {
      title: this.titleValue,
      members,
    }
    writeJsonAtomic(this.membersFile, payload)
  }

  private persistRuntime(): void {
    const members: Record<string, RuntimeMemberRecord> = {}
    for (const [name, member] of this.membersMap.entries()) {
      members[name] = pickRuntimeMember(member)
    }
    const payload: RuntimeStateFile = {
      swarm_id: this.swarmId,
      created_at: this.createdAt,
      finished: this.finishedFlag,
      members,
    }
    writeJsonAtomic(this.runtimeFile, payload)
  }

  private persistAll(): void {
    this.persistMembers()
    this.persistRuntime()
  }

  member(name: string): SwarmMemberRecord | null {
    return this.membersMap.get(name.toLowerCase()) ?? null
  }

  mutableMember(name: string): MutableMemberRecord | null {
    return this.membersMap.get(name.toLowerCase()) ?? null
  }

  allMembers(): readonly SwarmMemberRecord[] {
    return [...this.membersMap.values()]
  }

  memberNames(): readonly string[] {
    return [...this.membersMap.keys()]
  }

  workers(options: { readonly includeKilled?: boolean } = {}): readonly SwarmMemberRecord[] {
    const includeKilled = options.includeKilled === true
    return [...this.membersMap.values()].filter(
      (m) => m.role !== 'coordinator' && (includeKilled || !m.killed),
    )
  }

  liveWorkers(): readonly SwarmMemberRecord[] {
    return this.workers({ includeKilled: false })
  }

  liveWorkerCount(): number {
    return this.liveWorkers().length
  }

  addMember(input: AddMemberInput): SwarmMemberRecord {
    const lower = input.name.toLowerCase()
    const now = nowIso()
    const created: MutableMemberRecord = {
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
      workspace: input.workspace ?? { kind: 'inherit', path: this.workspaceRoot, owned: false },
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
    }
    this.membersMap.set(lower, created)
    this.persistAll()
    this.onChange()
    return created
  }

  removePendingMember(name: string): void {
    const lower = name.toLowerCase()
    const current = this.membersMap.get(lower)
    if (current === undefined || current.killed) return
    this.membersMap.delete(lower)
    this.persistAll()
    this.onChange()
  }

  transitionMember(
    name: string,
    transition: MemberLifecycleTransition,
  ): { readonly member: SwarmMemberRecord; readonly unlockedBoardTools: boolean } {
    const current = this.requireMutableMember(name)
    const result: MemberTransitionResult = applyMemberLifecycleTransition(current, transition)
    Object.assign(current, result.patch, { updated_at: nowIso() })
    const touchesNative = Object.keys(result.patch).some((key) => NATIVE_KEY_SET.has(key))
    if (touchesNative) {
      this.persistMembers()
    }
    this.persistRuntime()
    this.onChange()
    return {
      member: current,
      unlockedBoardTools: result.unlockedBoardTools,
    }
  }

  updateMemberMetadata(
    name: string,
    patch: MemberMetadataPatch,
    options: { readonly persist?: boolean } = {},
  ): SwarmMemberRecord {
    const current = this.requireMutableMember(name)
    Object.assign(current, patch, { updated_at: nowIso() })
    if (options.persist !== false) {
      const touchesNative = Object.keys(patch).some((key) => NATIVE_KEY_SET.has(key))
      if (touchesNative) {
        this.persistMembers()
      }
      this.persistRuntime()
    }
    this.onChange()
    return current
  }

  setMemberChannels(name: string, channels: readonly string[]): SwarmMemberRecord {
    const current = this.requireMutableMember(name)
    current.channels = [...channels]
    current.updated_at = nowIso()
    this.persistAll()
    this.onChange()
    return current
  }

  markRead(name: string, seq: number): void {
    const member = this.membersMap.get(name.toLowerCase())
    if (member === undefined) return
    const next = Math.max(member.last_read_seq, Number(seq) || 0)
    if (next !== member.last_read_seq) {
      member.last_read_seq = next
      member.updated_at = nowIso()
      this.persistAll()
      this.onChange()
    }
  }

  markSeen(name: string, seq: number): void {
    const member = this.membersMap.get(name.toLowerCase())
    if (member === undefined) return
    const next = Math.max(member.last_nudged_seq, Number(seq) || 0)
    if (next !== member.last_nudged_seq) {
      member.last_nudged_seq = next
      member.updated_at = nowIso()
      this.persistAll()
      this.onChange()
    }
  }

  markParkBlocked(name: string, seq: number): void {
    const member = this.membersMap.get(name.toLowerCase())
    if (member === undefined) return
    const next = Math.max(member.last_park_blocked_seq, Number(seq) || 0)
    if (next !== member.last_park_blocked_seq) {
      member.last_park_blocked_seq = next
      member.updated_at = nowIso()
      this.persistAll()
      this.onChange()
    }
  }

  private requireMutableMember(name: string): MutableMemberRecord {
    const member = this.membersMap.get(name.toLowerCase())
    if (member === undefined) {
      throw new Error(`no swarm member named ${JSON.stringify(name)}`)
    }
    return member
  }

  private hydrateMembersFromDisk(
    diskRoster: NativeMembersFile,
    diskRuntime: RuntimeStateFile,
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
      const runtimeWorkspaces = parseRuntimeWorkspaces(rt?.workspaces)
      const now = nowIso()
      const hydrated: MutableMemberRecord = {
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
        paused: Boolean(rt?.paused),
        finished: Boolean(rt?.finished),
        fork_of: rt?.fork_of ?? null,
        workspace: rt?.workspace ?? { kind: 'inherit', path: this.workspaceRoot, owned: false },
        ...(runtimeWorkspaces !== undefined ? { workspaces: runtimeWorkspaces } : {}),
        boardToolsUnlocked: Boolean(rt?.boardToolsUnlocked),
        step_count: Number(rt?.step_count) || 0,
        created_at: rt?.created_at ?? now,
        updated_at: rt?.updated_at ?? now,
        ...(rt?.dsh_subagent_name !== undefined ? { dsh_subagent_name: rt.dsh_subagent_name } : {}),
        ...(rt?.dsh_session_id !== undefined ? { dsh_session_id: rt.dsh_session_id } : {}),
        ...(turnEnd !== undefined
          ? { dsh_last_turn_end: Number.isSafeInteger(turnEnd) && turnEnd >= 0 ? turnEnd : -1 }
          : {}),
        ...(rt?.board_tools_unlock_pending === true ? { board_tools_unlock_pending: true } : {}),
      }
      this.membersMap.set(lower, hydrated)
    }
  }
}
