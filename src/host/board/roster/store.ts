import { dirname } from 'node:path'
import {
  applyMemberLifecycleTransition,
  SWARM_TITLE_MAX_CHARS,
  SwarmPromptSuggestionViewSchema,
  type MemberLifecycleTransition,
  type MemberTransitionResult,
  type NativeMemberRecord,
  type NativeMembersFile,
  type RuntimeStateFile,
  type SwarmMemberRecord,
  type SwarmMonitorMode,
  type SwarmPromptSuggestionView,
  type SwarmStallAlert,
} from '@shared'
import { loadValidatedBoardMetadata, nowIso } from '@host/persistence'
import { writeJsonAtomic } from '@host/platform'
import { recoverRosterOnMount, type MountRecoveryReport } from './recovery.ts'
import {
  buildCreatedMemberRecord,
  buildRuntimeStatePayload,
  hydrateMembersMap,
  pickNativeMember,
} from './hydration.ts'
import {
  NATIVE_KEY_SET,
  type AddMemberInput,
  type BoardRosterOptions,
  type MemberMetadataPatch,
  type MutableMemberRecord,
} from '../types.ts'

export class BoardRoster {
  readonly swarmId: string
  readonly workspaceRoot: string
  readonly membersFile: string
  readonly runtimeFile: string
  readonly createdAt: string
  readonly membersMap = new Map<string, MutableMemberRecord>()
  readonly mountRecovery: MountRecoveryReport

  #titleVal: string
  #done: boolean
  #transition: RuntimeStateFile['lifecycle']
  #suggestion: SwarmPromptSuggestionView | null
  #monMode: SwarmMonitorMode | undefined
  #monExplicit: boolean
  #monMs: number | undefined
  #stall: SwarmStallAlert | null
  #monNote: string | null
  readonly #format: Pick<RuntimeStateFile, 'format_version' | 'legacy_through_seq'>
  readonly #opts: BoardRosterOptions

  constructor(options: BoardRosterOptions) {
    this.#opts = options
    this.swarmId = options.swarmId
    this.workspaceRoot = options.workspaceRoot
    this.membersFile = options.membersFile
    this.runtimeFile = options.runtimeFile

    const metadata = loadValidatedBoardMetadata({
      dir: dirname(options.membersFile),
      membersFile: options.membersFile,
      runtimeFile: options.runtimeFile,
      swarmId: options.swarmId,
      defaultCreatedAt: nowIso(),
      records: options.records,
      ...(options.formatPolicy !== undefined ? { policy: options.formatPolicy } : {}),
    })
    const diskRoster = metadata.roster
    const diskRuntime = metadata.runtime

    this.#format = metadata.existed
      ? {
          format_version: diskRuntime.format_version ?? 1,
          ...(diskRuntime.legacy_through_seq !== undefined
            ? { legacy_through_seq: diskRuntime.legacy_through_seq }
            : {}),
        }
      : { format_version: 3, legacy_through_seq: 0 }
    this.#titleVal = diskRoster.title
    this.createdAt = diskRuntime.created_at
    this.#done = Boolean(diskRuntime.finished)
    this.#transition = diskRuntime.lifecycle
    const parsedSuggestion =
      diskRuntime.prompt_suggestion != null
        ? SwarmPromptSuggestionViewSchema.safeParse(diskRuntime.prompt_suggestion)
        : null
    this.#suggestion = parsedSuggestion?.success ? parsedSuggestion.data : null
    this.#monMode = diskRuntime.monitor_mode
    this.#monExplicit =
      diskRuntime.monitor_mode_explicit === true || diskRuntime.monitor_mode !== undefined
    this.#monMs = diskRuntime.monitor_threshold_ms
    this.#stall = diskRuntime.stall_alert ?? null
    this.#monNote = null
    hydrateMembersMap(
      this.membersMap,
      diskRoster,
      diskRuntime,
      this.workspaceRoot,
      metadata.legacyVerifierNames,
    )
    this.mountRecovery = recoverRosterOnMount(this.membersMap, this.#done, {
      enabled: options.recoverOnMount === true,
      ...(options.liveMemberStates !== undefined
        ? { liveMemberStates: options.liveMemberStates }
        : {}),
    })
    if (this.mountRecovery.mutated || (!metadata.existed && !options.readOnly)) {
      this.#saveMembers()
      this.#saveRuntime()
    }
  }

  get title() {
    return this.#titleVal
  }
  get finished() {
    return this.#done
  }
  get promptSuggestion() {
    return this.#suggestion
  }
  get monitorMode() {
    return this.#monMode
  }
  get monitorModeExplicit() {
    return this.#monExplicit
  }
  get monitorThresholdMs() {
    return this.#monMs
  }
  get stallAlert() {
    return this.#stall
  }
  get monitorStatusNote() {
    return this.#monNote
  }

  #save(members: boolean, runtime: boolean): void {
    if (members) this.#saveMembers()
    if (runtime) this.#saveRuntime()
    this.#opts.onChange()
  }

  setMonitorConfig(mode: SwarmMonitorMode, thresholdMs?: number): void {
    this.#opts.assertWritable?.()
    this.#monMode = mode
    this.#monExplicit = true
    if (thresholdMs !== undefined) this.#monMs = thresholdMs
    this.#save(false, true)
  }

  setStallAlert(alert: SwarmStallAlert | null, options: { readonly persist?: boolean } = {}): void {
    const prevKey = this.#stall?.incident_key ?? null
    const nextKey = alert?.incident_key ?? null
    if (prevKey === nextKey && this.#stall?.reason === alert?.reason) return
    if (options.persist !== false) this.#opts.assertWritable?.()
    this.#stall = alert
    this.#save(false, options.persist !== false)
  }

  setMonitorStatusNote(note: string | null): void {
    if (this.#monNote === note) return
    this.#monNote = note
    this.#opts.onChange()
  }

  setTitle(title: string): void {
    this.#opts.assertWritable?.()
    this.#titleVal = title.slice(0, SWARM_TITLE_MAX_CHARS)
    this.#save(true, false)
  }

  get lifecycle() {
    return this.#transition
  }

  setFinished(finished: boolean, lifecycle: RuntimeStateFile['lifecycle']): void {
    this.#opts.assertWritable?.()
    const prev = this.#done
    const previous = this.#transition
    this.#done = finished
    this.#transition = lifecycle
    try {
      this.#saveRuntime()
    } catch (error) {
      this.#done = prev
      this.#transition = previous
      throw error
    }
  }

  setPromptSuggestion(suggestion: SwarmPromptSuggestionView | null): void {
    this.#opts.assertWritable?.()
    this.#suggestion =
      suggestion === null ? null : SwarmPromptSuggestionViewSchema.parse(suggestion)
    this.#save(false, true)
  }

  #saveMembers(): void {
    this.#opts.assertWritable?.()
    const members: Record<string, NativeMemberRecord> = {}
    for (const [name, member] of this.membersMap.entries()) {
      members[name] = pickNativeMember(member)
    }
    const payload: NativeMembersFile = { title: this.#titleVal, members }
    writeJsonAtomic(this.membersFile, payload)
  }

  #saveRuntime(): void {
    this.#opts.assertWritable?.()
    writeJsonAtomic(this.runtimeFile, {
      lifecycle: this.#transition,
      ...buildRuntimeStatePayload({
        format: this.#format,
        swarmId: this.swarmId,
        workspaceRoot: this.workspaceRoot,
        createdAt: this.createdAt,
        finished: this.#done,
        membersMap: this.membersMap,
        promptSuggestion: this.#suggestion,
        monitorMode: this.#monMode,
        monitorModeExplicit: this.#monExplicit,
        monitorThresholdMs: this.#monMs,
        stallAlert: this.#stall,
      }),
    })
  }

  member(name: string): SwarmMemberRecord | null {
    return this.mutableMember(name)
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
    this.#save(true, true)
    return created
  }

  removePendingMember(name: string): void {
    const lower = name.toLowerCase()
    const current = this.membersMap.get(lower)
    if (current === undefined || current.killed) return
    this.membersMap.delete(lower)
    this.#save(true, true)
  }

  transitionMember(
    name: string,
    transition: MemberLifecycleTransition,
  ): { readonly member: SwarmMemberRecord; readonly unlockedBoardTools: boolean } {
    const current = this.#reqMember(name)
    const result: MemberTransitionResult = applyMemberLifecycleTransition(current, transition)
    Object.assign(current, result.patch, { updated_at: nowIso() })
    this.#save(
      Object.keys(result.patch).some((key) => NATIVE_KEY_SET.has(key)),
      true,
    )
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
    const current = this.#reqMember(name)
    Object.assign(current, patch, { updated_at: nowIso() })
    const persist = options.persist !== false
    this.#save(persist && Object.keys(patch).some((key) => NATIVE_KEY_SET.has(key)), persist)
    return current
  }

  setMemberChannels(name: string, channels: readonly string[]): SwarmMemberRecord {
    const current = this.#reqMember(name)
    current.channels = [...channels]
    current.updated_at = nowIso()
    this.#save(true, true)
    return current
  }

  #stepCursors(name: string, seq: number, read: boolean, seen: boolean, persistRt: boolean): void {
    const member = this.membersMap.get(name.toLowerCase())
    if (member === undefined) return
    const target = Number(seq) || 0
    const nextRead = read ? Math.max(member.last_read_seq, target) : member.last_read_seq
    const nextSeen = seen ? Math.max(member.last_nudged_seq, target) : member.last_nudged_seq
    const readChanged = read && nextRead !== member.last_read_seq
    const seenChanged = seen && nextSeen !== member.last_nudged_seq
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
    if (seenChanged) member.last_nudged_seq = nextSeen
    const saveRt = persistRt || runtimeChanged
    if (saveRt) member.updated_at = nowIso()
    this.#save(true, saveRt)
  }

  markRead(name: string, seq: number): void {
    this.#stepCursors(name, seq, true, false, true)
  }

  markSeen(name: string, seq: number): void {
    this.#stepCursors(name, seq, false, true, true)
  }

  markReadAndSeen(name: string, seq: number): void {
    this.#stepCursors(name, seq, true, true, false)
  }

  markParkBlocked(name: string, seq: number): void {
    const member = this.membersMap.get(name.toLowerCase())
    if (member === undefined) return
    const next = Math.max(member.last_park_blocked_seq, Number(seq) || 0)
    if (next !== member.last_park_blocked_seq) {
      member.last_park_blocked_seq = next
      member.updated_at = nowIso()
      this.#save(true, true)
    }
  }

  #reqMember(name: string): MutableMemberRecord {
    const member = this.membersMap.get(name.toLowerCase())
    if (member === undefined) {
      throw new Error(`no swarm member named ${JSON.stringify(name)}`)
    }
    return member
  }
}
