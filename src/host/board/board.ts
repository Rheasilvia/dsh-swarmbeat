import { EventEmitter } from 'node:events'
import { join, resolve } from 'node:path'
import { canonicalizePath, pathBasename } from '@host/platform'
import type * as S from '@shared'
import * as fsStore from './fs-store.ts'
import {
  addBoardMemberWithEvent,
  appendBoardPostWithParts,
  applyBoardTransition,
  buildBoardReadView,
  mountBoardParts,
  recordLifecycleEvent,
  type MountedBoardParts,
} from './mount.ts'
import { findRoundStartSeq, lookupDuplicatePost } from './posting.ts'
import * as queries from './queries.ts'
import type { BoardLogDiagnostics } from './log.ts'
import type { MountRecoveryReport } from './recovery.ts'
import * as snapshots from './snapshots.ts'
import type { UpsertStageArtifactInput, UpsertStageArtifactResult } from './stage.ts'
import type { ArtifactFileFingerprint } from './stage-paths.ts'
import type * as T from './types.ts'
import { validatePostPreflight } from './validation.ts'

export class Board {
  readonly dir: string
  readonly swarmId: string
  readonly workspaceRoot: string
  readonly boardFile: string
  readonly membersFile: string
  readonly runtimeFile: string
  readonly viewFile: string
  readonly stageFile: string

  private readonly emitter = new EventEmitter()
  private readonly mountKey: string
  private readonly parts: MountedBoardParts
  private closedFlag = false
  private roundEpochValue = 0

  constructor(options: T.BoardOptions) {
    this.emitter.setMaxListeners(0)
    this.dir = resolve(options.dir)
    this.swarmId = options.swarmId ?? (pathBasename(this.dir) || 'swarm')
    this.boardFile = join(this.dir, 'board.jsonl')
    this.membersFile = join(this.dir, 'members.json')
    this.runtimeFile = join(this.dir, 'runtime.json')
    this.viewFile = join(this.dir, 'swarm_view', 'view.json')
    this.stageFile = join(this.dir, 'stage.json')
    const readOnly = options.readOnly === true
    this.mountKey = canonicalizePath(this.dir)
    this.parts = mountBoardParts({
      dir: this.dir,
      swarmId: this.swarmId,
      options,
      readOnly,
      isClosed: () => this.closedFlag,
      emitChange: () => {
        this.emitter.emit('change')
      },
      emitStage: (snapshot) => {
        this.emitter.emit('stage', snapshot)
      },
    })
    this.workspaceRoot = this.parts.workspaceRoot
    if (!readOnly) fsStore.registerMountedBoard(this.mountKey, this)
  }

  get messages(): readonly S.BoardRecord[] {
    return this.parts.log.records
  }
  get head(): number {
    return this.parts.log.head
  }
  get reservedFloor(): number {
    return this.parts.log.reservedFloor
  }
  get logDiagnostics(): BoardLogDiagnostics {
    return this.parts.log.diagnostics()
  }
  get title(): string {
    return this.parts.roster.title
  }
  get finished(): boolean {
    return this.parts.roster.finished
  }
  get isClosed(): boolean {
    return this.closedFlag
  }
  get roundEpoch(): number {
    return this.roundEpochValue
  }
  assertWritable(): void {
    this.parts.assertWritable()
  }
  get promptSuggestion(): S.SwarmPromptSuggestionView | null {
    return this.parts.roster.promptSuggestion
  }
  get monitorMode(): S.SwarmMonitorMode | undefined {
    return this.parts.roster.monitorMode
  }
  get monitorModeExplicit(): boolean {
    return this.parts.roster.monitorModeExplicit
  }
  get monitorThresholdMs(): number | undefined {
    return this.parts.roster.monitorThresholdMs
  }
  get stallAlert(): S.SwarmStallAlert | null {
    return this.parts.roster.stallAlert
  }
  get monitorStatusNote(): string | null {
    return this.parts.roster.monitorStatusNote
  }
  setMonitorConfig(mode: S.SwarmMonitorMode, thresholdMs?: number): void {
    this.parts.roster.setMonitorConfig(mode, thresholdMs)
  }
  setStallAlert(alert: S.SwarmStallAlert | null): void {
    this.parts.roster.setStallAlert(alert)
  }
  setMonitorStatusNote(note: string | null): void {
    this.parts.roster.setMonitorStatusNote(note)
  }
  get mountRecovery(): MountRecoveryReport {
    return this.parts.roster.mountRecovery
  }
  get events() {
    return this.parts.events
  }
  get tasks() {
    return this.parts.tasks
  }
  tasksSnapshot(): S.TaskBoardSnapshot {
    return this.parts.tasks.snapshot()
  }

  onPost(listener: (message: S.DecoratedBoardMessage) => void): () => void {
    this.emitter.on('post', listener)
    return () => this.emitter.off('post', listener)
  }
  onChange(listener: () => void): () => void {
    this.emitter.on('change', listener)
    return () => this.emitter.off('change', listener)
  }
  onStageChange(listener: (snapshot: S.StageSnapshot) => void): () => void {
    this.emitter.on('stage', listener)
    return () => this.emitter.off('stage', listener)
  }
  onClose(listener: () => void): () => void {
    this.emitter.on('close', listener)
    return () => this.emitter.off('close', listener)
  }
  setTitle(title: string): void {
    this.parts.roster.setTitle(title)
  }
  setFinished(finished = true): void {
    const prev = this.parts.roster.finished
    if (prev !== finished) {
      this.roundEpochValue += 1
    }
    this.parts.roster.setFinished(finished)
    if (prev !== finished) {
      recordLifecycleEvent(
        this.parts,
        'coordinator',
        finished ? 'swarm_finished' : 'swarm_reopened',
        this.swarmId,
        { finished },
      )
    }
  }
  setPromptSuggestion(s: S.SwarmPromptSuggestionView | null): void {
    this.parts.roster.setPromptSuggestion(s)
  }
  coordinator(): S.SwarmMemberRecord | null {
    return this.member('coordinator')
  }
  member(name: string): S.SwarmMemberRecord | null {
    return this.parts.roster.member(name)
  }
  allMembers(): readonly S.SwarmMemberRecord[] {
    return this.parts.roster.allMembers()
  }
  memberNames(): readonly string[] {
    return this.parts.roster.memberNames()
  }
  workers(
    options: { readonly includeKilled?: boolean; readonly includeRetired?: boolean } = {},
  ): readonly S.SwarmMemberRecord[] {
    return this.parts.roster.workers(options)
  }
  liveWorkers(): readonly S.SwarmMemberRecord[] {
    return this.parts.roster.liveWorkers()
  }
  liveWorkerCount(): number {
    return this.parts.roster.liveWorkerCount()
  }
  homeChannelOf(memberOrName: S.SwarmMemberRecord | string): string {
    return this.parts.channelRegistry.homeChannelOf(memberOrName)
  }
  addMember(input: T.AddMemberInput): S.SwarmMemberRecord {
    return addBoardMemberWithEvent(this.parts, input)
  }
  removePendingMember(name: string): void {
    this.parts.roster.removePendingMember(name)
  }
  transitionMember(name: string, transition: S.MemberLifecycleTransition): S.SwarmMemberRecord {
    return applyBoardTransition(this.parts, name, transition)
  }
  transitionMemberDetailed(
    name: string,
    transition: S.MemberLifecycleTransition,
  ): T.DetailedMemberTransition {
    return this.parts.roster.transitionMember(name, transition)
  }
  updateMemberMetadata(
    name: string,
    patch: T.MemberMetadataPatch,
    options: { readonly persist?: boolean } = {},
  ): S.SwarmMemberRecord {
    return this.parts.roster.updateMemberMetadata(name, patch, options)
  }
  markRead(name: string, seq: number): void {
    this.parts.roster.markRead(name, seq)
  }
  markSeen(name: string, seq: number): void {
    this.parts.roster.markSeen(name, seq)
  }
  markParkBlocked(name: string, seq: number): void {
    this.parts.roster.markParkBlocked(name, seq)
  }

  validatePost(input: T.ValidatePostInput): T.ValidatedPostOutput {
    return validatePostPreflight(
      this.parts.roster.membersMap,
      this.parts.channelRegistry.channelsMap,
      (member) => this.homeChannelOf(member),
      input,
    )
  }

  posts(): readonly S.BoardPostRecord[] {
    return this.parts.log.posts()
  }
  decorateMessage(msg: S.BoardPostRecord): S.DecoratedBoardMessage {
    return queries.decorateBoardMessage(this.readView(), msg)
  }
  currentRoundStartSeq(): number {
    return findRoundStartSeq(this.parts.log.records)
  }
  lookupRequestId(input: T.LookupRequestInput): T.AppendPostResult | null {
    const { log, requestIds, receipts } = this.parts
    return lookupDuplicatePost(
      { log, requestIds, receipts, readView: () => this.readView(), onPost: this.emitPost },
      input,
    )
  }
  recordDeliveryOutcome(input: T.RecordDeliveryInput): void {
    this.parts.receipts.recordOutcome({
      ...input,
      roundStartSeq: input.roundStartSeq ?? this.currentRoundStartSeq(),
    })
  }
  deliveryDetail(seq: number): S.PostDeliveryDetail {
    return this.parts.receipts.getDetail(seq, this.parts.roster.membersMap)
  }
  deliveryDetails(seqs: readonly number[]): Readonly<Record<string, S.PostDeliveryDetail>> {
    const out: Record<string, S.PostDeliveryDetail> = {}
    for (const seq of seqs) out[String(seq)] = this.deliveryDetail(seq)
    return out
  }
  recordPostWarnings(seq: number, warnings: readonly string[]): void {
    this.parts.receipts.appendWarnings(seq, warnings)
  }
  async append(input: T.AppendPostInput): Promise<T.AppendPostResult> {
    return appendBoardPostWithParts(this.swarmId, this.parts, input, this.emitPost)
  }
  async postSystem(text: string, channel = 'main'): Promise<T.AppendPostResult> {
    return this.append({ agent: 'system', text, channel, system: true })
  }
  visibleTo(
    memberOrName: S.SwarmMemberRecord | string,
    options: { readonly channel?: string | null } = {},
  ): readonly S.DecoratedBoardMessage[] {
    return queries.visibleMessagesForMember(this.readView(), memberOrName, options)
  }
  concerns(
    member: S.SwarmMemberRecord | null | undefined,
    msg: S.BoardPostRecord | S.DecoratedBoardMessage | null | undefined,
    options: { readonly mentionsOnly?: boolean } = {},
  ): boolean {
    return queries.messageConcernsMember(this.readView(), member, msg, options)
  }
  read(memberName: string, options: T.ReadBoardOptions = {}): T.ReadBoardResult {
    return queries.readMemberBoard(
      this.readView(),
      memberName,
      options,
      (name, seq) => this.parts.roster.markReadAndSeen(name, seq),
      this.parts.receipts,
    )
  }
  lastPostOf(name: string): S.BoardPostRecord | null {
    return this.parts.log.lastPostOf(name)
  }
  hasPostSeq(seq: number): boolean {
    return this.parts.log.posts().some((post) => post.seq === seq)
  }
  status(): S.SwarmStatusSnapshot {
    return snapshots.buildStatusSnapshot(this.readView())
  }
  statusMarkdown(
    status: S.SwarmStatusSnapshot = this.status(),
    options: { readonly channels?: boolean } = {},
  ): string {
    return snapshots.formatBoardStatus(this.readView(), status, options.channels !== false)
  }
  formatMonitorStatus(
    status: S.SwarmStatusSnapshot = this.status(),
    options: { readonly channels?: boolean } = {},
  ): string {
    return snapshots.formatBoardMonitorStatus(this.readView(), status, options.channels !== false)
  }

  getChannel(name: string): S.SwarmChannelInfo | null {
    return this.parts.channelRegistry.getChannel(name)
  }
  async createChannel(input: T.ChannelCreateInput): Promise<S.SwarmChannelInfo> {
    return this.parts.channelRegistry.createChannel(input)
  }
  async archiveChannel(input: T.ChannelArchiveInput): Promise<S.SwarmChannelInfo> {
    return this.parts.channelRegistry.archiveChannel(input)
  }
  async subscribe(input: T.ChannelSubscriptionInput): Promise<S.SwarmMemberRecord> {
    return this.parts.channelRegistry.subscribe(input)
  }
  async unsubscribe(input: T.ChannelSubscriptionInput): Promise<S.SwarmMemberRecord> {
    return this.parts.channelRegistry.unsubscribe(input)
  }
  listChannels(): readonly S.SwarmChannelInfo[] {
    return this.parts.channelRegistry.listChannels()
  }

  graph(): S.SwarmGraphSnapshot {
    return snapshots.buildGraphSnapshot(this.readView())
  }
  snapshot(): T.BoardSnapshot {
    return snapshots.buildBoardSnapshot(this.readView())
  }
  projectionSummary(): S.SwarmProjectionSnapshot {
    return snapshots.buildProjectionSummary(this.readView())
  }
  readOverviewView(): S.SwarmOverviewView | null {
    return snapshots.readOverviewViewFromDisk(this.viewFile)
  }
  writeOverviewViewAtomic(view: S.SwarmOverviewView): void {
    snapshots.writeOverviewViewToDisk(this.viewFile, view)
  }
  stageArtifact(id: string): S.StageArtifactView | null {
    return this.parts.stageStore.artifact(id)
  }
  verifyStageEvidence(ref: S.TaskEvidenceRef): S.StageArtifactView | null {
    return this.parts.stageStore.verifyEvidence(ref)
  }
  stageArtifactFingerprint(id: string): ArtifactFileFingerprint | null {
    return this.parts.stageStore.artifactFingerprint(id)
  }
  stageSnapshot(): S.StageSnapshot {
    return this.parts.stageStore.snapshot()
  }
  upsertStageArtifact(input: UpsertStageArtifactInput): UpsertStageArtifactResult {
    return this.parts.stageStore.upsert(input)
  }
  refreshStageReleaseState(): boolean {
    return this.parts.stageStore.refreshReleaseState()
  }
  handleStageTargetMissing(dedupeKey: string): boolean {
    return this.parts.stageStore.handleTargetMissing(dedupeKey)
  }
  promoteStageArtifactExplicit(dedupeKey: string): boolean {
    return this.parts.stageStore.promoteExplicit(dedupeKey)
  }

  close(): void {
    this.closedFlag = true
    this.roundEpochValue += 1
    fsStore.releaseMountedBoard(this.mountKey, this)
    this.parts.writerLease?.release()
    this.emitter.emit('close')
    this.emitter.removeAllListeners()
  }

  private readonly emitPost = (decorated: S.DecoratedBoardMessage): void => {
    this.emitter.emit('post', decorated)
    this.emitter.emit('change')
  }
  private readView(): T.BoardReadView {
    return buildBoardReadView(this.swarmId, this.parts)
  }
}
