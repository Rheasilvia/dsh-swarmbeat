import { dirname } from 'node:path'
import {
  applyMemberLifecycleTransition,
  parseCanonicalMemberRole,
  SWARM_TITLE_MAX_CHARS,
  SwarmPromptSuggestionViewSchema,
  type MemberLifecycleTransition,
  type MemberTransitionResult,
  type NativeMemberRecord,
  type NativeMembersFile,
  type RuntimeMemberRecord,
  type RuntimeStateFile,
  type SwarmMemberRecord,
  type SwarmPromptSuggestionView,
} from '@shared'
import { writeJsonAtomic } from '@host/platform'
import { nowIso } from './fs-store.ts'
import { loadValidatedBoardMetadata } from './metadata-validation.ts'
import { recoverRosterOnMount, type MountRecoveryReport } from './recovery.ts'
import { hydrateMembersMap, pickNativeMember, pickRuntimeMember } from './roster-hydration.ts'
import {
  NATIVE_KEY_SET,
  type AddMemberInput,
  type BoardRosterOptions,
  type MemberMetadataPatch,
  type MutableMemberRecord,
} from './types.ts'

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
  private promptSuggestionValue: SwarmPromptSuggestionView | null
  private readonly onChange: () => void

  constructor(options: BoardRosterOptions) {
    this.swarmId = options.swarmId
    this.workspaceRoot = options.workspaceRoot
    this.membersFile = options.membersFile
    this.runtimeFile = options.runtimeFile
    this.onChange = options.onChange

    const metadata = loadValidatedBoardMetadata({
      dir: dirname(options.membersFile),
      membersFile: options.membersFile,
      runtimeFile: options.runtimeFile,
      swarmId: options.swarmId,
      defaultCreatedAt: nowIso(),
    })
    const diskRoster = metadata.roster
    const diskRuntime = metadata.runtime

    this.titleValue = diskRoster.title
    this.createdAt = diskRuntime.created_at
    this.finishedFlag = Boolean(diskRuntime.finished)
    const parsedSuggestion =
      diskRuntime.prompt_suggestion != null
        ? SwarmPromptSuggestionViewSchema.safeParse(diskRuntime.prompt_suggestion)
        : null
    this.promptSuggestionValue = parsedSuggestion?.success ? parsedSuggestion.data : null
    hydrateMembersMap(
      this.membersMap,
      diskRoster,
      diskRuntime,
      this.workspaceRoot,
      metadata.legacyVerifierNames,
    )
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

  get promptSuggestion(): SwarmPromptSuggestionView | null {
    return this.promptSuggestionValue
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

  setPromptSuggestion(suggestion: SwarmPromptSuggestionView | null): void {
    this.promptSuggestionValue =
      suggestion === null ? null : SwarmPromptSuggestionViewSchema.parse(suggestion)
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

  private hasV2Extensions(): boolean {
    for (const member of this.membersMap.values()) {
      if (
        member.duty !== undefined ||
        member.public_role !== undefined ||
        member.confinement !== undefined ||
        member.legacy_role_origin !== undefined ||
        member.retired === true
      ) {
        return true
      }
    }
    return false
  }

  private persistRuntime(): void {
    const members: Record<string, RuntimeMemberRecord> = {}
    for (const [name, member] of this.membersMap.entries()) {
      members[name] = pickRuntimeMember(member)
    }
    const payload: RuntimeStateFile = {
      ...(this.hasV2Extensions() ? { format_version: 2 } : {}),
      swarm_id: this.swarmId,
      workspace_root: this.workspaceRoot,
      created_at: this.createdAt,
      finished: this.finishedFlag,
      members,
      ...(this.promptSuggestionValue !== null
        ? { prompt_suggestion: this.promptSuggestionValue }
        : {}),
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
      ...(input.duty !== undefined ? { duty: input.duty } : {}),
      ...(input.public_role !== undefined ? { public_role: input.public_role } : {}),
      ...(input.confinement !== undefined ? { confinement: input.confinement } : {}),
      ...(input.legacy_role_origin !== undefined
        ? { legacy_role_origin: input.legacy_role_origin }
        : {}),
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

  private advanceCursors(
    name: string,
    seq: number,
    options: {
      readonly read: boolean
      readonly seen: boolean
      readonly alwaysPersistRuntime: boolean
    },
  ): void {
    const member = this.membersMap.get(name.toLowerCase())
    if (member === undefined) return
    const target = Number(seq) || 0
    const nextRead = options.read ? Math.max(member.last_read_seq, target) : member.last_read_seq
    const nextSeen = options.seen
      ? Math.max(member.last_nudged_seq, target)
      : member.last_nudged_seq
    const readChanged = options.read && nextRead !== member.last_read_seq
    const seenChanged = options.seen && nextSeen !== member.last_nudged_seq
    if (!readChanged && !seenChanged) return
    let runtimeChanged = false
    if (readChanged) {
      member.last_read_seq = nextRead
      if (member.notified_seqs) {
        const filtered = member.notified_seqs.filter((entry) => entry > nextRead)
        if (filtered.length !== member.notified_seqs.length) {
          member.notified_seqs = filtered
          runtimeChanged = true
        }
      }
    }
    if (seenChanged) {
      member.last_nudged_seq = nextSeen
    }
    const shouldPersistRuntime = options.alwaysPersistRuntime || runtimeChanged
    if (shouldPersistRuntime) {
      member.updated_at = nowIso()
    }
    this.persistMembers()
    if (shouldPersistRuntime) {
      this.persistRuntime()
    }
    this.onChange()
  }

  markRead(name: string, seq: number): void {
    this.advanceCursors(name, seq, { read: true, seen: false, alwaysPersistRuntime: true })
  }

  markSeen(name: string, seq: number): void {
    this.advanceCursors(name, seq, { read: false, seen: true, alwaysPersistRuntime: true })
  }

  markReadAndSeen(name: string, seq: number): void {
    this.advanceCursors(name, seq, { read: true, seen: true, alwaysPersistRuntime: false })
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
}
