import { EventEmitter } from 'node:events'
import { join, resolve } from 'node:path'
import { canonicalizePath, pathBasename } from '@host/platform'
import type {
  BoardPostRecord,
  BoardRecord,
  DecoratedBoardMessage,
  MemberLifecycleTransition,
  StageArtifactView,
  StageSnapshot,
  SwarmChannelInfo,
  SwarmGraphSnapshot,
  SwarmMemberRecord,
  SwarmOverviewView,
  SwarmProjectionSnapshot,
  SwarmPromptSuggestionView,
  SwarmStatusSnapshot,
} from '@shared'
import * as fsStore from './fs-store.ts'
import { ChannelRegistry } from './channels.ts'
import { BoardLog } from './log.ts'
import * as queries from './queries.ts'
import { sharedRateLimiter, type BoardRateLimiter } from './rate-limiter.ts'
import type { MountRecoveryReport } from './recovery.ts'
import { BoardRoster } from './roster.ts'
import { resolveBoardWorkspaceRoot } from './roster-hydration.ts'
import * as snapshots from './snapshots.ts'
import {
  BoardStageStore,
  type UpsertStageArtifactInput,
  type UpsertStageArtifactResult,
} from './stage.ts'
import type {
  AddMemberInput,
  AppendPostInput,
  AppendPostResult,
  BoardOptions,
  BoardReadView,
  BoardSnapshot,
  ChannelArchiveInput,
  ChannelCreateInput,
  ChannelSubscriptionInput,
  DetailedMemberTransition,
  MemberMetadataPatch,
  ReadBoardOptions,
  ReadBoardResult,
  ValidatePostInput,
  ValidatedPostOutput,
} from './types.ts'
import { prepareBoardPost, validatePostPreflight } from './validation.ts'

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
  private readonly log: BoardLog
  private readonly roster: BoardRoster
  private readonly channelRegistry: ChannelRegistry
  private readonly stageStore: BoardStageStore
  private readonly rateLimiter: BoardRateLimiter

  constructor(options: BoardOptions) {
    this.emitter.setMaxListeners(0)
    this.dir = resolve(options.dir)
    this.swarmId = options.swarmId ?? (pathBasename(this.dir) || 'swarm')
    this.boardFile = join(this.dir, 'board.jsonl')
    this.membersFile = join(this.dir, 'members.json')
    this.runtimeFile = join(this.dir, 'runtime.json')
    this.viewFile = join(this.dir, 'swarm_view', 'view.json')
    this.stageFile = join(this.dir, 'stage.json')
    const readOnly = options.readOnly === true
    this.workspaceRoot = resolveBoardWorkspaceRoot(
      this.runtimeFile,
      options.workspaceRoot,
      options.fallbackWorkspaceRoot,
      readOnly,
    )
    this.rateLimiter = options.rateLimiter ?? sharedRateLimiter()
    if (!readOnly) fsStore.ensureDir(this.dir)
    this.mountKey = canonicalizePath(this.dir)
    const alreadyMounted = fsStore.isBoardKeyMounted(this.mountKey)
    const recoverOnMount = !readOnly && !alreadyMounted && options.recoverOnMount !== false
    const emitChange = (): void => {
      this.emitter.emit('change')
    }
    this.log = new BoardLog(this.boardFile)
    this.roster = new BoardRoster({
      swarmId: this.swarmId,
      workspaceRoot: this.workspaceRoot,
      membersFile: this.membersFile,
      runtimeFile: this.runtimeFile,
      recoverOnMount,
      ...(options.liveMemberStates !== undefined
        ? { liveMemberStates: options.liveMemberStates }
        : {}),
      onChange: emitChange,
    })
    this.channelRegistry = new ChannelRegistry({
      log: this.log,
      roster: this.roster,
      onChange: emitChange,
    })
    this.stageStore = new BoardStageStore({
      swarmId: this.swarmId,
      stageFile: this.stageFile,
      workspaceRoot: this.workspaceRoot,
      boardDir: this.dir,
      readOnly,
      getHead: () => this.log.head,
      getMembersMap: () => this.roster.membersMap,
      onStage: (snapshot) => this.emitter.emit('stage', snapshot),
    })
    if (!readOnly && !alreadyMounted) fsStore.registerMountedBoard(this.mountKey, this)
  }

  get messages(): readonly BoardRecord[] {
    return this.log.records
  }
  get head(): number {
    return this.log.head
  }
  get title(): string {
    return this.roster.title
  }
  get finished(): boolean {
    return this.roster.finished
  }
  get promptSuggestion(): SwarmPromptSuggestionView | null {
    return this.roster.promptSuggestion
  }
  get mountRecovery(): MountRecoveryReport {
    return this.roster.mountRecovery
  }

  onPost(listener: (message: DecoratedBoardMessage) => void): () => void {
    this.emitter.on('post', listener)
    return () => this.emitter.off('post', listener)
  }
  onChange(listener: () => void): () => void {
    this.emitter.on('change', listener)
    return () => this.emitter.off('change', listener)
  }
  onStageChange(listener: (snapshot: StageSnapshot) => void): () => void {
    this.emitter.on('stage', listener)
    return () => this.emitter.off('stage', listener)
  }
  onClose(listener: () => void): () => void {
    this.emitter.on('close', listener)
    return () => this.emitter.off('close', listener)
  }
  setTitle(title: string): void {
    this.roster.setTitle(title)
  }
  setFinished(finished = true): void {
    this.roster.setFinished(finished)
  }
  setPromptSuggestion(s: SwarmPromptSuggestionView | null): void {
    this.roster.setPromptSuggestion(s)
  }
  coordinator(): SwarmMemberRecord | null {
    return this.member('coordinator')
  }
  member(name: string): SwarmMemberRecord | null {
    return this.roster.member(name)
  }
  allMembers(): readonly SwarmMemberRecord[] {
    return this.roster.allMembers()
  }
  memberNames(): readonly string[] {
    return this.roster.memberNames()
  }
  workers(options: { readonly includeKilled?: boolean } = {}): readonly SwarmMemberRecord[] {
    return this.roster.workers(options)
  }
  liveWorkers(): readonly SwarmMemberRecord[] {
    return this.roster.liveWorkers()
  }
  liveWorkerCount(): number {
    return this.roster.liveWorkerCount()
  }
  homeChannelOf(memberOrName: SwarmMemberRecord | string): string {
    return this.channelRegistry.homeChannelOf(memberOrName)
  }
  addMember(input: AddMemberInput): SwarmMemberRecord {
    return this.roster.addMember(input)
  }
  removePendingMember(name: string): void {
    this.roster.removePendingMember(name)
  }
  transitionMember(name: string, transition: MemberLifecycleTransition): SwarmMemberRecord {
    return this.roster.transitionMember(name, transition).member
  }
  transitionMemberDetailed(
    name: string,
    transition: MemberLifecycleTransition,
  ): DetailedMemberTransition {
    return this.roster.transitionMember(name, transition)
  }
  updateMemberMetadata(
    name: string,
    patch: MemberMetadataPatch,
    options: { readonly persist?: boolean } = {},
  ): SwarmMemberRecord {
    return this.roster.updateMemberMetadata(name, patch, options)
  }
  markRead(name: string, seq: number): void {
    this.roster.markRead(name, seq)
  }
  markSeen(name: string, seq: number): void {
    this.roster.markSeen(name, seq)
  }
  markParkBlocked(name: string, seq: number): void {
    this.roster.markParkBlocked(name, seq)
  }

  private postArgs() {
    return [
      this.roster.membersMap,
      this.channelRegistry.channelsMap,
      (member: SwarmMemberRecord) => this.homeChannelOf(member),
    ] as const
  }

  validatePost(input: ValidatePostInput): ValidatedPostOutput {
    return validatePostPreflight(...this.postArgs(), input)
  }

  posts(): readonly BoardPostRecord[] {
    return this.log.posts()
  }

  decorateMessage(msg: BoardPostRecord): DecoratedBoardMessage {
    return queries.decorateBoardMessage(this.readView(), msg)
  }

  async append(input: AppendPostInput): Promise<AppendPostResult> {
    return this.log.runSerialized(() => {
      if (!input.system && this.roster.finished) {
        throw new Error('the swarm is finished; reopen it with /swarmit before using swarm tools')
      }
      const prepared = prepareBoardPost(...this.postArgs(), input)
      const limitDecision = this.rateLimiter.allow()
      if (!limitDecision.allowed) throw limitDecision.error
      const record = this.log.appendPost({
        agent: prepared.agent,
        text: prepared.text,
        channel: prepared.channel,
      })
      const decorated = queries.decorateBoardMessage(this.readView(), record)
      this.emitter.emit('post', decorated)
      this.emitter.emit('change')
      return { seq: record.seq, message: decorated, warnings: prepared.warnings }
    })
  }

  async postSystem(text: string, channel = 'main'): Promise<AppendPostResult> {
    return this.append({ agent: 'system', text, channel, system: true })
  }

  visibleTo(
    memberOrName: SwarmMemberRecord | string,
    options: { readonly channel?: string | null } = {},
  ): readonly DecoratedBoardMessage[] {
    return queries.visibleMessagesForMember(this.readView(), memberOrName, options)
  }

  concerns(
    member: SwarmMemberRecord | null | undefined,
    msg: BoardPostRecord | DecoratedBoardMessage | null | undefined,
    options: { readonly mentionsOnly?: boolean } = {},
  ): boolean {
    return queries.messageConcernsMember(this.readView(), member, msg, options)
  }

  read(memberName: string, options: ReadBoardOptions = {}): ReadBoardResult {
    return queries.readMemberBoard(this.readView(), memberName, options, (name, seq) => {
      this.markRead(name, seq)
      this.markSeen(name, seq)
    })
  }

  lastPostOf(name: string): BoardPostRecord | null {
    return this.log.lastPostOf(name)
  }

  status(): SwarmStatusSnapshot {
    return snapshots.buildStatusSnapshot(this.readView())
  }

  statusMarkdown(
    status: SwarmStatusSnapshot = this.status(),
    options: { readonly channels?: boolean } = {},
  ): string {
    return snapshots.formatBoardStatus(this.readView(), status, options.channels !== false)
  }

  formatMonitorStatus(
    status: SwarmStatusSnapshot = this.status(),
    options: { readonly channels?: boolean } = {},
  ): string {
    return snapshots.formatBoardMonitorStatus(this.readView(), status, options.channels !== false)
  }

  getChannel(name: string): SwarmChannelInfo | null {
    return this.channelRegistry.getChannel(name)
  }

  async createChannel(input: ChannelCreateInput): Promise<SwarmChannelInfo> {
    return this.channelRegistry.createChannel(input)
  }

  async archiveChannel(input: ChannelArchiveInput): Promise<SwarmChannelInfo> {
    return this.channelRegistry.archiveChannel(input)
  }

  async subscribe(input: ChannelSubscriptionInput): Promise<SwarmMemberRecord> {
    return this.channelRegistry.subscribe(input)
  }

  async unsubscribe(input: ChannelSubscriptionInput): Promise<SwarmMemberRecord> {
    return this.channelRegistry.unsubscribe(input)
  }

  listChannels(): readonly SwarmChannelInfo[] {
    return this.channelRegistry.listChannels()
  }

  graph(): SwarmGraphSnapshot {
    return snapshots.buildGraphSnapshot(this.readView())
  }

  snapshot(): BoardSnapshot {
    return snapshots.buildBoardSnapshot(this.readView())
  }

  projectionSummary(): SwarmProjectionSnapshot {
    return snapshots.buildProjectionSummary(this.readView())
  }

  readOverviewView(): SwarmOverviewView | null {
    return snapshots.readOverviewViewFromDisk(this.viewFile)
  }

  writeOverviewViewAtomic(view: SwarmOverviewView): void {
    snapshots.writeOverviewViewToDisk(this.viewFile, view)
  }

  stageArtifact(id: string): StageArtifactView | null {
    return this.stageStore.artifact(id)
  }

  stageSnapshot(): StageSnapshot {
    return this.stageStore.snapshot()
  }

  upsertStageArtifact(input: UpsertStageArtifactInput): UpsertStageArtifactResult {
    return this.stageStore.upsert(input)
  }

  refreshStageReleaseState(): boolean {
    return this.stageStore.refreshReleaseState()
  }

  handleStageTargetMissing(dedupeKey: string): boolean {
    return this.stageStore.handleTargetMissing(dedupeKey)
  }

  promoteStageArtifactExplicit(dedupeKey: string): boolean {
    return this.stageStore.promoteExplicit(dedupeKey)
  }

  close(): void {
    fsStore.releaseMountedBoard(this.mountKey, this)
    this.emitter.emit('close')
    this.emitter.removeAllListeners()
  }

  private readView(): BoardReadView {
    return {
      swarmId: this.swarmId,
      title: this.roster.title,
      finished: this.roster.finished,
      promptSuggestion: this.roster.promptSuggestion,
      createdAt: this.roster.createdAt,
      head: this.log.head,
      records: this.log.records,
      membersMap: this.roster.membersMap,
      channelsMap: this.channelRegistry.channelsMap,
    }
  }
}
