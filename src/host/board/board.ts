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
  buildPostExecutionDeps,
  mountBoardParts,
  reconcileAcceptedTaskEvidence,
  recordLifecycleEvent,
  type MountedBoardParts,
} from './mount.ts'
import { findRoundStartSeq, flushPendingPostBroadcast, lookupDuplicatePost } from './posting.ts'
import * as queries from './queries.ts'
import type { BoardLogDiagnostics } from './log.ts'
import type { MountRecoveryReport } from './recovery.ts'
import * as snapshots from './snapshots.ts'
import type { UpsertStageArtifactInput } from './stage.ts'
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
  private readOnlyFlag: boolean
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
    this.readOnlyFlag = readOnly
    this.mountKey = canonicalizePath(this.dir)
    this.parts = mountBoardParts({
      dir: this.dir,
      swarmId: this.swarmId,
      options,
      readOnly,
      isClosed: () => this.closedFlag,
      emitChange: () => this.emitter.emit('change'),
      emitStage: (snapshot) => this.emitter.emit('stage', snapshot),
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

  private on<A extends unknown[]>(event: string, fn: (...args: A) => void): () => void {
    this.emitter.on(event, fn)
    return () => this.emitter.off(event, fn)
  }
  onPost(fn: (message: S.DecoratedBoardMessage) => void): () => void {
    return this.on('post', fn)
  }
  onChange(fn: () => void): () => void {
    return this.on('change', fn)
  }
  onStageChange(fn: (snapshot: S.StageSnapshot) => void): () => void {
    return this.on('stage', fn)
  }
  onClose(fn: () => void): () => void {
    return this.on('close', fn)
  }
  setTitle(title: string): void {
    this.parts.roster.setTitle(title)
  }
  setFinished(finished = true): void {
    this.parts.assertWritable()
    const prev = this.parts.roster.finished
    if (prev !== finished) {
      this.roundEpochValue += 1
      this.parts.log.pendingBroadcasts.clear()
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
  coordinator() {
    return this.member('coordinator')
  }
  member(name: string) {
    return this.parts.roster.member(name)
  }
  allMembers() {
    return this.parts.roster.allMembers()
  }
  memberNames() {
    return this.parts.roster.memberNames()
  }
  workers(options: { readonly includeKilled?: boolean; readonly includeRetired?: boolean } = {}) {
    return this.parts.roster.workers(options)
  }
  liveWorkers() {
    return this.parts.roster.liveWorkers()
  }
  liveWorkerCount() {
    return this.parts.roster.liveWorkerCount()
  }
  homeChannelOf(memberOrName: S.SwarmMemberRecord | string) {
    return this.parts.channelRegistry.homeChannelOf(memberOrName)
  }
  addMember(input: T.AddMemberInput) {
    return addBoardMemberWithEvent(this.parts, input)
  }
  removePendingMember(name: string) {
    this.parts.roster.removePendingMember(name)
  }
  transitionMember(name: string, transition: S.MemberLifecycleTransition) {
    return applyBoardTransition(this.parts, name, transition)
  }
  transitionMemberDetailed(name: string, transition: S.MemberLifecycleTransition) {
    return this.parts.roster.transitionMember(name, transition)
  }
  updateMemberMetadata(
    name: string,
    patch: T.MemberMetadataPatch,
    options: { readonly persist?: boolean } = {},
  ) {
    return this.parts.roster.updateMemberMetadata(name, patch, options)
  }
  markRead(name: string, seq: number) {
    this.parts.roster.markRead(name, seq)
  }
  markSeen(name: string, seq: number) {
    this.parts.roster.markSeen(name, seq)
  }
  markParkBlocked(name: string, seq: number) {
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
  lookupRequestId(input: T.LookupRequestInput) {
    return lookupDuplicatePost(
      buildPostExecutionDeps(this.swarmId, this.parts, this.emitPost),
      input,
    )
  }
  flushPendingBroadcast(seq: number) {
    flushPendingPostBroadcast(buildPostExecutionDeps(this.swarmId, this.parts, this.emitPost), seq)
  }
  refreshReadOnlyAcceptance() {
    if (this.readOnlyFlag) reconcileAcceptedTaskEvidence(this.parts, true)
  }
  recordDeliveryOutcome(input: T.RecordDeliveryInput) {
    this.parts.receipts.recordOutcome({
      ...input,
      roundStartSeq: input.roundStartSeq ?? this.currentRoundStartSeq(),
    })
  }
  deliveryDetail(seq: number) {
    return this.parts.receipts.getDetail(seq, this.parts.roster.membersMap)
  }
  deliveryDetails(seqs: readonly number[]): Readonly<Record<string, S.PostDeliveryDetail>> {
    return Object.fromEntries(seqs.map((s) => [String(s), this.deliveryDetail(s)]))
  }
  recordPostWarnings(seq: number, warnings: readonly string[]) {
    this.parts.receipts.appendWarnings(seq, warnings)
  }
  append(input: T.AppendPostInput) {
    return appendBoardPostWithParts(this.swarmId, this.parts, input, this.emitPost)
  }
  postSystem(text: string, channel = 'main') {
    return this.append({ agent: 'system', text, channel, system: true })
  }
  visibleTo(
    memberOrName: S.SwarmMemberRecord | string,
    options: { readonly channel?: string | null } = {},
  ) {
    return queries.visibleMessagesForMember(this.readView(), memberOrName, options)
  }
  concerns(
    member: S.SwarmMemberRecord | null | undefined,
    msg: S.BoardPostRecord | S.DecoratedBoardMessage | null | undefined,
    options: { readonly mentionsOnly?: boolean } = {},
  ) {
    return queries.messageConcernsMember(this.readView(), member, msg, options)
  }
  read(memberName: string, options: T.ReadBoardOptions = {}) {
    return queries.readMemberBoard(
      this.readView(),
      memberName,
      options,
      (name, seq) => this.parts.roster.markReadAndSeen(name, seq),
      this.parts.receipts,
    )
  }
  lastPostOf(name: string) {
    return this.parts.log.lastPostOf(name)
  }
  hasPostSeq(seq: number) {
    return this.parts.log.posts().some((post) => post.seq === seq)
  }
  status() {
    return snapshots.buildStatusSnapshot(this.readView())
  }
  statusMarkdown(status = this.status(), options: { readonly channels?: boolean } = {}) {
    return snapshots.formatBoardStatus(this.readView(), status, options.channels !== false)
  }
  formatMonitorStatus(status = this.status(), options: { readonly channels?: boolean } = {}) {
    return snapshots.formatBoardMonitorStatus(this.readView(), status, options.channels !== false)
  }
  getChannel(name: string) {
    return this.parts.channelRegistry.getChannel(name)
  }
  createChannel(input: T.ChannelCreateInput) {
    return this.parts.channelRegistry.createChannel(input)
  }
  archiveChannel(input: T.ChannelArchiveInput) {
    return this.parts.channelRegistry.archiveChannel(input)
  }
  subscribe(input: T.ChannelSubscriptionInput) {
    return this.parts.channelRegistry.subscribe(input)
  }
  unsubscribe(input: T.ChannelSubscriptionInput) {
    return this.parts.channelRegistry.unsubscribe(input)
  }
  listChannels() {
    return this.parts.channelRegistry.listChannels()
  }
  graph() {
    return snapshots.buildGraphSnapshot(this.readView())
  }
  snapshot() {
    return snapshots.buildBoardSnapshot(this.readView())
  }
  projectionSummary() {
    return snapshots.buildProjectionSummary(this.readView())
  }
  readOverviewView() {
    return snapshots.readOverviewViewFromDisk(this.viewFile)
  }
  writeOverviewViewAtomic(view: S.SwarmOverviewView) {
    snapshots.writeOverviewViewToDisk(this.viewFile, view)
  }
  stageArtifact(id: string) {
    return this.parts.stageStore.artifact(id)
  }
  verifyStageEvidence(ref: S.TaskEvidenceRef) {
    return this.parts.stageStore.verifyEvidence(ref)
  }
  stageArtifactFingerprint(id: string) {
    return this.parts.stageStore.artifactFingerprint(id)
  }
  stageSnapshot() {
    return this.parts.stageStore.snapshot()
  }
  upsertStageArtifact(input: UpsertStageArtifactInput) {
    return this.parts.stageStore.upsert(input)
  }
  refreshStageReleaseState() {
    return this.parts.stageStore.refreshReleaseState()
  }
  handleStageTargetMissing(dedupeKey: string) {
    return this.parts.stageStore.handleTargetMissing(dedupeKey)
  }
  promoteStageArtifactExplicit(dedupeKey: string) {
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
