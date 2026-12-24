import { dirname } from 'node:path'
import {
  applyMemberLifecycleTransition,
  SWARM_TITLE_MAX_CHARS,
  SwarmPromptSuggestionViewSchema,
  type MemberLifecycleTransition,
  type MemberTransitionResult,
  type NativeMemberRecord,
  type NativeMembersFile,
  type SwarmMemberRecord,
  type SwarmMonitorMode,
  type SwarmPromptSuggestionView,
  type SwarmStallAlert,
} from '@shared'
import { writeJsonAtomic } from '@host/platform'
import { nowIso } from './fs-store.ts'
import { loadValidatedBoardMetadata } from './metadata-validation.ts'
import { recoverRosterOnMount, type MountRecoveryReport } from './recovery.ts'
import {
  buildCreatedMemberRecord,
  buildRuntimeStatePayload,
  hydrateMembersMap,
  pickNativeMember,
} from './roster-hydration.ts'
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
  private monitorModeValue: SwarmMonitorMode | undefined
  private monitorModeExplicitFlag: boolean
  private monitorThresholdMsValue: number | undefined
  private stallAlertValue: SwarmStallAlert | null
  private monitorStatusNoteValue: string | null
  private readonly onChange: () => void
  private readonly assertWritable: (() => void) | undefined

  constructor(options: BoardRosterOptions) {
    this.swarmId = options.swarmId
    this.workspaceRoot = options.workspaceRoot
    this.membersFile = options.membersFile
    this.runtimeFile = options.runtimeFile
    this.onChange = options.onChange
    this.assertWritable = options.assertWritable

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
    this.monitorModeValue = diskRuntime.monitor_mode
    this.monitorModeExplicitFlag =
      diskRuntime.monitor_mode_explicit === true || diskRuntime.monitor_mode !== undefined
    this.monitorThresholdMsValue = diskRuntime.monitor_threshold_ms
    this.stallAlertValue = diskRuntime.stall_alert ?? null
    this.monitorStatusNoteValue = null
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

  get title() {
    return this.titleValue
  }
  get finished() {
    return this.finishedFlag
  }
  get promptSuggestion() {
    return this.promptSuggestionValue
  }
  get monitorMode() {
    return this.monitorModeValue
  }
  get monitorModeExplicit() {
    return this.monitorModeExplicitFlag
  }
  get monitorThresholdMs() {
    return this.monitorThresholdMsValue
  }
  get stallAlert() {
    return this.stallAlertValue
  }
  get monitorStatusNote() {
    return this.monitorStatusNoteValue
  }

  setMonitorConfig(mode: SwarmMonitorMode, thresholdMs?: number): void {
    this.assertWritable?.()
    this.monitorModeValue = mode
    this.monitorModeExplicitFlag = true
    if (thresholdMs !== undefined) this.monitorThresholdMsValue = thresholdMs
    this.persistRuntime()
    this.onChange()
  }

  setStallAlert(alert: SwarmStallAlert | null, options: { readonly persist?: boolean } = {}): void {
    const prevKey = this.stallAlertValue?.incident_key ?? null
    const nextKey = alert?.incident_key ?? null
    if (prevKey === nextKey && this.stallAlertValue?.reason === alert?.reason) return
    if (options.persist !== false) this.assertWritable?.()
    this.stallAlertValue = alert
    if (options.persist !== false) this.persistRuntime()
    this.onChange()
  }

  setMonitorStatusNote(note: string | null): void {
    if (this.monitorStatusNoteValue === note) return
    this.monitorStatusNoteValue = note
    this.onChange()
  }

  setTitle(title: string): void {
    this.assertWritable?.()
    this.titleValue = title.slice(0, SWARM_TITLE_MAX_CHARS)
    this.persistMembers()
    this.onChange()
  }

  setFinished(finished = true): void {
    this.assertWritable?.()
    this.finishedFlag = finished
    this.persistRuntime()
    this.onChange()
  }

  setPromptSuggestion(suggestion: SwarmPromptSuggestionView | null): void {
    this.assertWritable?.()
    this.promptSuggestionValue =
      suggestion === null ? null : SwarmPromptSuggestionViewSchema.parse(suggestion)
    this.persistRuntime()
    this.onChange()
  }

  private persistMembers(): void {
    this.assertWritable?.()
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
    this.assertWritable?.()
    writeJsonAtomic(
      this.runtimeFile,
      buildRuntimeStatePayload({
        swarmId: this.swarmId,
        workspaceRoot: this.workspaceRoot,
        createdAt: this.createdAt,
        finished: this.finishedFlag,
        membersMap: this.membersMap,
        promptSuggestion: this.promptSuggestionValue,
        monitorMode: this.monitorModeValue,
        monitorModeExplicit: this.monitorModeExplicitFlag,
        monitorThresholdMs: this.monitorThresholdMsValue,
        stallAlert: this.stallAlertValue,
      }),
    )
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

  workers(
    options: { readonly includeKilled?: boolean; readonly includeRetired?: boolean } = {},
  ): readonly SwarmMemberRecord[] {
    const includeKilled = options.includeKilled === true
    const includeRetired = options.includeRetired === true
    return [...this.membersMap.values()].filter(
      (m) =>
        m.role !== 'coordinator' &&
        (includeKilled || !m.killed) &&
        (includeRetired || m.retired !== true),
    )
  }

  liveWorkers(): readonly SwarmMemberRecord[] {
    return this.workers({ includeKilled: false, includeRetired: false })
  }

  liveWorkerCount(): number {
    return this.liveWorkers().length
  }

  addMember(input: AddMemberInput): SwarmMemberRecord {
    const created = buildCreatedMemberRecord(input, this.workspaceRoot)
    this.membersMap.set(created.name, created)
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
