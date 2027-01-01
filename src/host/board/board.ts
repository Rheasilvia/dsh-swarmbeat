import { EventEmitter } from 'node:events'
import { join, resolve } from 'node:path'
import { pathBasename } from '@host/platform'
import type * as S from '@shared'
import * as mount from './mount.ts'
import type { MountedBoardParts } from './mount.ts'
import * as posting from './messaging/posting.ts'
import type { PostExecutionDeps } from './messaging/posting.ts'
import * as queries from './queries.ts'
import { lastPostOfMember, type BoardLogDiagnostics } from '@host/persistence'
import type { MountRecoveryReport } from './roster/recovery.ts'
import * as snapshots from './snapshots.ts'
import type { UpsertStageArtifactInput } from './stage/store.ts'
import { postsFromMessages } from './types.ts'
import type * as T from './types.ts'
import { validatePostInput } from './roster/validation.ts'

export class Board {
  readonly dir: string
  readonly swarmId: string
  readonly workspaceRoot: string
  readonly boardFile: string
  readonly membersFile: string
  readonly runtimeFile: string
  readonly viewFile: string
  readonly stageFile: string
  readonly #emitter = new EventEmitter()
  readonly #p: MountedBoardParts
  readonly #postCtx: PostExecutionDeps
  #ro: boolean
  #closed = false
  #epoch = 0
  constructor(options: T.BoardOptions) {
    this.#emitter.setMaxListeners(0)
    this.dir = resolve(options.dir)
    this.swarmId = options.swarmId ?? (pathBasename(this.dir) || 'swarm')
    this.boardFile = join(this.dir, 'board.jsonl')
    this.membersFile = join(this.dir, 'members.json')
    this.runtimeFile = join(this.dir, 'runtime.json')
    this.viewFile = join(this.dir, 'swarm_view', 'view.json')
    this.stageFile = join(this.dir, 'stage.json')
    const readOnly = options.readOnly === true
    this.#ro = readOnly
    this.#p = mount.mountBoardParts({
      dir: this.dir,
      swarmId: this.swarmId,
      options,
      readOnly,
      isClosed: () => this.#closed,
      emitChange: () => this.#emitter.emit('change'),
      emitStage: (snapshot) => this.#emitter.emit('stage', snapshot),
    })
    this.workspaceRoot = this.#p.wsRoot
    this.#postCtx = {
      parts: this.#p,
      readView: () => this.#readView(),
      onPost: this.#emitPost,
    }
  }

  get messages(): readonly S.BoardRecord[] {
    return this.#p.log.published(this.#p.events)
  }
  get head(): number {
    return this.#p.log.head
  }
  get reservedFloor(): number {
    return this.#p.log.reservedFloor
  }
  get logDiagnostics(): BoardLogDiagnostics {
    return this.#p.log.diagnostics()
  }
  get title(): string {
    return this.#p.roster.title
  }
  get finished(): boolean {
    return this.#p.roster.finished
  }
  get isClosed(): boolean {
    return this.#closed
  }
  get roundEpoch(): number {
    return this.#epoch
  }
  assertWritable(): void {
    this.#p.checkW()
  }
  get promptSuggestion(): S.SwarmPromptSuggestionView | null {
    return this.#p.roster.promptSuggestion
  }
  get monitorMode(): S.SwarmMonitorMode | undefined {
    return this.#p.roster.monitorMode
  }
  get monitorThresholdMs(): number | undefined {
    return this.#p.roster.monitorThresholdMs
  }
  get monitorTickKey() {
    return this.#p.roster.monitorTickKey
  }
  set monitorTickKey(key: string | undefined) {
    this.#p.roster.monitorTickKey = key
  }
  get stallAlert(): S.SwarmStallAlert | null {
    return this.#p.roster.stallAlert
  }
  setMonitorConfig(mode: S.SwarmMonitorMode, thresholdMs?: number): void {
    this.#p.roster.setMonitorConfig(mode, thresholdMs)
  }
  setStallAlert(alert: S.SwarmStallAlert | null): void {
    this.#p.roster.setStallAlert(alert)
  }
  setMonitorStatusNote(note: string | null): void {
    this.#p.roster.setMonitorStatusNote(note)
  }
  get mountRecovery(): MountRecoveryReport {
    return this.#p.roster.mountRecovery
  }
  get events() {
    return this.#p.events
  }
  get tasks() {
    return this.#p.tasks
  }
  tasksSnapshot(): S.TaskBoardSnapshot {
    return this.#p.tasks.snapshot()
  }
  #on<A extends unknown[]>(event: string, fn: (...args: A) => void): () => void {
    this.#emitter.on(event, fn)
    return () => this.#emitter.off(event, fn)
  }
  onPost(fn: (message: S.DecoratedBoardMessage) => void): () => void {
    return this.#on('post', fn)
  }
  onWake(fn: PostExecutionDeps['onPost']) {
    return this.#on('wake', fn)
  }
  onChange(fn: () => void): () => void {
    return this.#on('change', fn)
  }
  onStageChange(fn: (snapshot: S.StageSnapshot) => void): () => void {
    return this.#on('stage', fn)
  }
  onClose(fn: () => void): () => void {
    return this.#on('close', fn)
  }
  setTitle(title: string): void {
    this.#p.roster.setTitle(title)
  }
  setFinished(finished = true, doneSeq?: number): void {
    mount.setBoardFinishedWithEvent(this.#p, this.swarmId, finished, doneSeq, () => {
      this.#epoch += 1
      this.#emitter.emit('change')
    })
  }
  setPromptSuggestion(s: S.SwarmPromptSuggestionView | null): void {
    this.#p.roster.setPromptSuggestion(s)
  }
  coordinator() {
    return this.member('coordinator')
  }
  member(name: string) {
    return this.#p.roster.member(name)
  }
  allMembers() {
    return this.#p.roster.allMembers()
  }
  memberNames() {
    return this.#p.roster.memberNames()
  }
  workers(options: { readonly includeKilled?: boolean; readonly includeRetired?: boolean } = {}) {
    return this.#p.roster.workers(options)
  }
  liveWorkers() {
    return this.#p.roster.liveWorkers()
  }
  liveWorkerCount() {
    return this.#p.roster.liveWorkerCount()
  }
  homeChannelOf(memberOrName: S.SwarmMemberRecord | string) {
    return this.#p.ch.homeChannelOf(memberOrName)
  }
  addMember(input: T.AddMemberInput) {
    return mount.addBoardMemberWithEvent(this.#p, input)
  }
  removePendingMember(name: string) {
    this.#p.roster.removePendingMember(name)
  }
  transitionMember(name: string, transition: S.MemberLifecycleTransition) {
    return mount.applyBoardTransition(this.#p, name, transition)
  }
  transitionMemberDetailed(name: string, transition: S.MemberLifecycleTransition) {
    return this.#p.roster.transitionMember(name, transition)
  }
  updateMemberMetadata(
    name: string,
    patch: T.MemberMetadataPatch,
    options: { readonly persist?: boolean } = {},
  ) {
    return this.#p.roster.updateMemberMetadata(name, patch, options)
  }
  markRead(name: string, seq: number) {
    this.#p.roster.markRead(name, seq)
  }
  markSeen(name: string, seq: number) {
    this.#p.roster.markSeen(name, seq)
  }
  markParkBlocked(name: string, seq: number) {
    this.#p.roster.markParkBlocked(name, seq)
  }

  validatePost(input: T.ValidatePostInput): T.ValidatedPostOutput {
    return validatePostInput(
      this.#p.roster.membersMap,
      this.#p.ch.channelsMap,
      (member) => this.homeChannelOf(member),
      input,
    )
  }

  posts(): readonly S.BoardPostRecord[] {
    return postsFromMessages(this.messages)
  }
  rawPostBySeq(seq: number): S.BoardPostRecord | undefined {
    return this.#p.log.posts().find((p) => p.seq === seq)
  }
  decorateMessage(msg: S.BoardPostRecord): S.DecoratedBoardMessage {
    return queries.decorateBoardMessage(this.#readView(), msg)
  }
  currentRoundStartSeq(): number {
    return posting.findCurrentRoundStartSeq(this.#p.log.records, this.#p.events)
  }
  hasFinishedPostSeq(seq: number): boolean {
    return posting.hasFinishedDoneSeq(this.#p.events, seq)
  }
  lookupRequestId(input: T.LookupRequestInput) {
    return posting.lookupDuplicatePost(this.#postCtx, input)
  }
  flushPendingBroadcast(seq: number) {
    posting.flushPendingPostBroadcast(this.#postCtx, seq)
  }
  refreshAcceptance(ids?: ReadonlySet<string>) {
    if (!this.#ro) this.assertWritable()
    mount.reconcileAcceptedTaskEvidence(this.#p, this.#ro, ids)
  }
  recordDeliveryOutcome(input: T.RecordDeliveryInput) {
    this.#p.receipts.recordOutcome({
      ...input,
      roundStartSeq: input.roundStartSeq ?? this.currentRoundStartSeq(),
    })
  }
  isUnread(seq: number, name: string, cursor: number) {
    return this.#p.receipts.isUnread(seq, name, cursor)
  }
  markOmittedNotice(seq: number, name: string) {
    this.#p.receipts.markOmitted(seq, name, this.currentRoundStartSeq())
  }
  isOmittedNotice(seq: number, name: string) {
    return this.#p.receipts.isOmitted(seq, name)
  }
  hasDeferredRead(seq: number, name: string) {
    return this.#p.receipts.hasDeferredRead(seq, name)
  }
  deliveryDetail(seq: number) {
    const { log, events, receipts, roster } = this.#p
    const post = log.postAt(seq)
    const route = post && events.isPublished(post) ? post.route : undefined
    return receipts.getDetail(seq, roster.membersMap, route, this.#p.canDeliverMonitorAlert)
  }
  deliveryDetails(seqs: readonly number[]): Readonly<Record<string, S.PostDeliveryDetail>> {
    return Object.fromEntries(seqs.map((s) => [String(s), this.deliveryDetail(s)]))
  }
  recordPostWarnings(seq: number, warnings: readonly string[]) {
    this.#p.receipts.appendWarnings(seq, warnings)
  }
  append(input: T.AppendPostInput) {
    return posting.executeAppendPost(this.#postCtx, input)
  }
  postSystem(text: string, channel = 'main', to: readonly string[] = []) {
    return this.append({ agent: 'system', text, channel, system: true, to })
  }
  visibleTo(
    memberOrName: S.SwarmMemberRecord | string,
    options: { readonly channel?: string | null } = {},
  ) {
    return queries.visibleMessagesForMember(this.#readView(), memberOrName, options)
  }
  concerns(
    member: S.SwarmMemberRecord | null | undefined,
    msg: S.BoardPostRecord | S.DecoratedBoardMessage | null | undefined,
    options: { readonly mentionsOnly?: boolean } = {},
  ) {
    return queries.messageConcernsMember(this.#readView(), member, msg, options)
  }
  read(memberName: string, options: T.ReadBoardOptions = {}) {
    return queries.readMemberBoard(
      this.#readView(),
      memberName,
      options,
      (name, seq) => this.#p.roster.markReadAndSeen(name, seq),
      this.#p.receipts,
    )
  }
  lastPostOf(name: string) {
    return lastPostOfMember(this.messages, name)
  }
  hasPostSeq(seq: number) {
    return this.posts().some((post) => post.seq === seq)
  }
  status() {
    return snapshots.buildStatusSnapshot(this.#readView())
  }
  statusMarkdown(status = this.status(), options: { readonly channels?: boolean } = {}) {
    return snapshots.formatBoardStatus(this.#readView(), status, options.channels !== false)
  }
  formatMonitorStatus(status = this.status(), options: { readonly channels?: boolean } = {}) {
    return snapshots.formatBoardMonitorStatus(this.#readView(), status, options.channels !== false)
  }
  getChannel(name: string) {
    return this.#p.ch.getChannel(name)
  }
  createChannel(input: T.ChannelCreateInput) {
    return this.#p.ch.createChannel(input)
  }
  archiveChannel(input: T.ChannelArchiveInput) {
    return this.#p.ch.archiveChannel(input)
  }
  subscribe(input: T.ChannelSubscriptionInput) {
    return this.#p.ch.subscribe(input)
  }
  unsubscribe(input: T.ChannelSubscriptionInput) {
    return this.#p.ch.unsubscribe(input)
  }
  listChannels() {
    return this.#p.ch.listChannels()
  }
  graph() {
    return snapshots.buildGraphSnapshot(this.#readView())
  }
  snapshot() {
    return snapshots.buildBoardSnapshot(this.#readView())
  }
  projectionSummary() {
    return snapshots.buildProjectionSummary(this.#readView())
  }
  readOverviewView() {
    return snapshots.readOverviewViewFromDisk(this.viewFile)
  }
  writeOverviewViewAtomic(view: S.SwarmOverviewView) {
    snapshots.writeOverviewViewToDisk(this.viewFile, view)
  }
  stageArtifact(id: string) {
    return this.#p.stage.artifact(id)
  }
  verifyStageEvidence(ref: S.TaskEvidenceRef) {
    return this.#p.stage.verifyEvidence(ref)
  }
  stageArtifactFingerprint(id: string) {
    return this.#p.stage.artifactFingerprint(id)
  }
  stageSnapshot() {
    return this.#p.stage.snapshot()
  }
  upsertStageArtifact(input: UpsertStageArtifactInput) {
    return this.#p.stage.upsert(input)
  }
  refreshStageReleaseState() {
    return this.#p.stage.refreshReleaseState()
  }
  handleStageTargetMissing(dedupeKey: string) {
    return this.#p.stage.handleTargetMissing(dedupeKey)
  }
  promoteStageArtifactExplicit(dedupeKey: string) {
    return this.#p.stage.promoteExplicit(dedupeKey)
  }

  close(): void {
    this.#closed = true
    this.#epoch += 1
    this.#p.lease?.release()
    this.#emitter.emit('close')
    this.#emitter.removeAllListeners()
  }

  readonly #emitPost: PostExecutionDeps['onPost'] = (
    decorated,
    retry,
    closesRound,
    skipSelfRead,
  ) => {
    this.#emitter.emit('wake', decorated, retry, closesRound, skipSelfRead)
    if (retry) return
    this.#emitter.emit('post', decorated)
    this.#emitter.emit('change')
  }
  #readView(): T.BoardReadView {
    return mount.buildBoardReadView(this.swarmId, this.#p)
  }
}
