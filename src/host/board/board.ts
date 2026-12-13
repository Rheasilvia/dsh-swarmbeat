import { EventEmitter } from 'node:events'
import { join, resolve } from 'node:path'
import type {
  BoardPostRecord,
  BoardRecord,
  DecoratedBoardMessage,
  MemberLifecycleTransition,
  SwarmChannelInfo,
  SwarmGraphSnapshot,
  SwarmMemberRecord,
  SwarmMemberState,
  SwarmOverviewView,
  SwarmProjectionSnapshot,
  SwarmStatusSnapshot,
} from '@shared'
import { ChannelRegistry } from './channels.ts'
import { BoardLog } from './log.ts'
import {
  decorateBoardMessage,
  memberParkedOn,
  memberStateOf,
  messageConcernsMember,
  readMemberBoard,
  visibleMessagesForMember,
} from './queries.ts'
import { BoardRoster } from './roster.ts'
import {
  buildBoardSnapshot,
  buildGraphSnapshot,
  buildProjectionSummary,
  buildStatusSnapshot,
  readOverviewViewFromDisk,
  writeOverviewViewToDisk,
} from './snapshots.ts'
import type {
  AddMemberInput,
  AppendPostInput,
  AppendPostResult,
  BoardOptions,
  BoardReadView,
  BoardSnapshot,
  ChannelCreateInput,
  ChannelSubscriptionInput,
  MemberMetadataPatch,
  ReadBoardOptions,
  ReadBoardResult,
  ValidatePostInput,
} from './types.ts'
import { prepareBoardPost, validateChannelNameInput } from './validation.ts'
import { ensureDir } from './fs-store.ts'

export class Board {
  readonly dir: string
  readonly swarmId: string
  readonly workspaceRoot: string
  readonly boardFile: string
  readonly membersFile: string
  readonly runtimeFile: string
  readonly viewFile: string

  private readonly emitter = new EventEmitter()
  private readonly log: BoardLog
  private readonly roster: BoardRoster
  private readonly channelRegistry: ChannelRegistry

  constructor(options: BoardOptions) {
    this.dir = resolve(options.dir)
    this.swarmId = options.swarmId ?? (this.dir.split('/').pop() || 'swarm')
    this.workspaceRoot = resolve(options.workspaceRoot ?? process.cwd())
    this.boardFile = join(this.dir, 'board.jsonl')
    this.membersFile = join(this.dir, 'members.json')
    this.runtimeFile = join(this.dir, 'runtime.json')
    this.viewFile = join(this.dir, 'swarm_view', 'view.json')

    ensureDir(this.dir)
    const emitChange = (): void => {
      this.emitter.emit('change')
    }
    this.log = new BoardLog(this.boardFile)
    this.roster = new BoardRoster({
      swarmId: this.swarmId,
      workspaceRoot: this.workspaceRoot,
      membersFile: this.membersFile,
      runtimeFile: this.runtimeFile,
      onChange: emitChange,
    })
    this.channelRegistry = new ChannelRegistry({
      log: this.log,
      roster: this.roster,
      onChange: emitChange,
    })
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

  onPost(listener: (message: DecoratedBoardMessage) => void): () => void {
    this.emitter.on('post', listener)
    return () => {
      this.emitter.off('post', listener)
    }
  }

  onChange(listener: () => void): () => void {
    this.emitter.on('change', listener)
    return () => {
      this.emitter.off('change', listener)
    }
  }

  setTitle(title: string): void {
    this.roster.setTitle(title)
  }

  setFinished(finished = true): void {
    this.roster.setFinished(finished)
  }

  persistMembers(): void {
    this.roster.persistMembers()
  }

  persistRuntime(): void {
    this.roster.persistRuntime()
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

  isPaused(memberOrName: SwarmMemberRecord | string): boolean {
    const member = typeof memberOrName === 'string' ? this.member(memberOrName) : memberOrName
    return member !== null && member.paused
  }

  setPaused(name: string, paused: boolean): void {
    if (this.member(name) === null) return
    this.transitionMember(name, { type: 'set_paused', paused })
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
  ): { readonly member: SwarmMemberRecord; readonly unlockedBoardTools: boolean } {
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

  validateName(name: string): void {
    this.roster.validateName(name)
  }

  validateAdd(
    name: string,
    options: { readonly by?: string; readonly maxLiveWorkers?: number } = {},
  ): void {
    this.roster.validateAdd(name, options)
  }

  validateChannelName(channel: string): string {
    return validateChannelNameInput(channel)
  }

  validatePost(input: ValidatePostInput): { readonly body: string; readonly channel: string } {
    const prepared = prepareBoardPost(
      this.roster.membersMap,
      this.channelRegistry.channelsMap,
      (member) => this.homeChannelOf(member),
      {
        agent: input.agent,
        text: input.text,
        ...(input.channel !== undefined ? { channel: input.channel } : {}),
      },
      input.additionalRosterNames !== undefined
        ? { additionalRosterNames: input.additionalRosterNames }
        : {},
    )
    return { body: prepared.text, channel: prepared.channel }
  }

  posts(): readonly BoardPostRecord[] {
    return this.log.posts()
  }

  decorateMessage(msg: BoardPostRecord): DecoratedBoardMessage {
    return decorateBoardMessage(this.readView(), msg)
  }

  async append(input: AppendPostInput): Promise<AppendPostResult> {
    return this.log.runSerialized(() => {
      const prepared = prepareBoardPost(
        this.roster.membersMap,
        this.channelRegistry.channelsMap,
        (member) => this.homeChannelOf(member),
        input,
      )
      const record = this.log.appendPost({
        agent: prepared.agent,
        text: prepared.text,
        channel: prepared.channel,
      })
      const decorated = decorateBoardMessage(this.readView(), record)
      this.emitter.emit('post', decorated)
      this.emitter.emit('change')
      return {
        seq: record.seq,
        message: decorated,
        warnings: prepared.warnings,
      }
    })
  }

  async postSystem(text: string, channel = 'main'): Promise<AppendPostResult> {
    return this.append({ agent: 'system', text, channel, system: true })
  }

  visibleTo(
    memberOrName: SwarmMemberRecord | string,
    options: { readonly channel?: string | null } = {},
  ): readonly DecoratedBoardMessage[] {
    return visibleMessagesForMember(this.readView(), memberOrName, options)
  }

  concerns(
    member: SwarmMemberRecord | null | undefined,
    msg: BoardPostRecord | DecoratedBoardMessage | null | undefined,
    options: { readonly mentionsOnly?: boolean } = {},
  ): boolean {
    return messageConcernsMember(this.readView(), member, msg, options)
  }

  read(memberName: string, options: ReadBoardOptions = {}): ReadBoardResult {
    return readMemberBoard(this.readView(), memberName, options, (name, seq) => {
      this.markRead(name, seq)
    })
  }

  lastPostOf(name: string): BoardPostRecord | null {
    return this.log.lastPostOf(name)
  }

  stateOf(member: SwarmMemberRecord | null | undefined): SwarmMemberState {
    return memberStateOf(member)
  }

  parkedOn(member: SwarmMemberRecord | null | undefined): string {
    return memberParkedOn(member)
  }

  status(): SwarmStatusSnapshot {
    return buildStatusSnapshot(this.readView())
  }

  hasChannel(name: string): boolean {
    return this.channelRegistry.hasChannel(name)
  }

  getChannel(name: string): SwarmChannelInfo | null {
    return this.channelRegistry.getChannel(name)
  }

  async createChannel(input: ChannelCreateInput): Promise<SwarmChannelInfo> {
    return this.channelRegistry.createChannel(input)
  }

  async archiveChannel(input: {
    readonly name: string
    readonly by?: string
  }): Promise<SwarmChannelInfo> {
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
    return buildGraphSnapshot(this.readView())
  }

  snapshot(): BoardSnapshot {
    return buildBoardSnapshot(this.readView())
  }

  projectionSummary(): SwarmProjectionSnapshot {
    return buildProjectionSummary(this.readView())
  }

  readOverviewView(): SwarmOverviewView | null {
    return readOverviewViewFromDisk(this.viewFile)
  }

  writeOverviewViewAtomic(view: SwarmOverviewView): void {
    writeOverviewViewToDisk(this.viewFile, view)
  }

  close(): void {
    this.emitter.removeAllListeners()
  }

  private readView(): BoardReadView {
    return {
      swarmId: this.swarmId,
      title: this.roster.title,
      finished: this.roster.finished,
      createdAt: this.roster.createdAt,
      head: this.log.head,
      records: this.log.records,
      membersMap: this.roster.membersMap,
      channelsMap: this.channelRegistry.channelsMap,
    }
  }
}

export async function createBoard(options: BoardOptions): Promise<Board> {
  const board = new Board(options)
  board.persistMembers()
  board.persistRuntime()
  return board
}
