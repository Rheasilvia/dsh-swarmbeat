import { EventEmitter } from 'node:events'
import {
  SWARM_TITLE_MAX_CHARS,
  type BoardPostRecord,
  type BoardRecord,
  type DecoratedBoardMessage,
  type SwarmChannelInfo,
  type SwarmGraphSnapshot,
  type SwarmMemberRecord,
  type SwarmMemberState,
  type SwarmOverviewView,
  type SwarmProjectionSnapshot,
  type SwarmStatusSnapshot,
} from '#protocol'
import {
  createBoardMutableState,
  persistMembersToDisk,
  persistRuntimeToDisk,
  postsFromMessages,
  type AddMemberInput,
  type AppendPostInput,
  type AppendPostResult,
  type BoardMutableState,
  type BoardOptions,
  type BoardSnapshot,
  type ChannelCreateInput,
  type ChannelSubscriptionInput,
  type MutableMemberRecord,
  type ReadBoardOptions,
  type ReadBoardResult,
  type ValidatePostInput,
} from './board-types.ts'
import {
  validateChannelNameInput,
  validateMemberAdd,
  validateMemberName,
  validatePostInput,
} from './board-validation.ts'
import {
  archiveChannelRecord,
  createChannelRecord,
  getChannelInfo,
  homeChannelOfMember,
  listChannelInfos,
  subscribeMemberToChannel,
  unsubscribeMemberFromChannel,
} from './board-channels.ts'
import {
  addBoardMember,
  appendBoardPost,
  initializeBoardDisk,
  markBoardParkBlocked,
  markBoardRead,
  markBoardSeen,
  removePendingBoardMember,
  setBoardMemberPaused,
  updateBoardMember,
} from './board-members.ts'
import {
  decorateBoardMessage,
  lastPostOfMember,
  memberParkedOn,
  memberStateOf,
  messageConcernsMember,
  readMemberBoard,
  visibleMessagesForMember,
} from './board-queries.ts'
import {
  buildBoardSnapshot,
  buildGraphSnapshot,
  buildProjectionSummary,
  buildStatusSnapshot,
  readOverviewViewFromDisk,
  writeOverviewViewToDisk,
} from './board-snapshots.ts'

export class Board {
  readonly dir: string
  readonly swarmId: string
  readonly workspaceRoot: string
  readonly boardFile: string
  readonly membersFile: string
  readonly runtimeFile: string
  readonly viewFile: string
  messages: BoardRecord[]
  head: number

  private readonly emitter = new EventEmitter()
  private lock: Promise<void> = Promise.resolve()
  private titleValue: string
  private finishedFlag: boolean
  private readonly mutableState: BoardMutableState

  constructor(options: BoardOptions) {
    const init = initializeBoardDisk(options)
    this.dir = init.dir
    this.swarmId = init.swarmId
    this.workspaceRoot = init.workspaceRoot
    this.boardFile = init.boardFile
    this.membersFile = init.membersFile
    this.runtimeFile = init.runtimeFile
    this.viewFile = init.viewFile
    this.messages = init.messages
    this.head = init.head
    this.titleValue = init.title
    this.finishedFlag = init.finished
    this.mutableState = createBoardMutableState(init, this.emitter, {
      getHead: () => this.head,
      setHead: (seq: number) => {
        this.head = seq
      },
      getTitle: () => this.titleValue,
      getFinished: () => this.finishedFlag,
    })
  }

  get title(): string {
    return this.titleValue
  }

  get finished(): boolean {
    return this.finishedFlag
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
    this.titleValue = title.slice(0, SWARM_TITLE_MAX_CHARS)
    this.persistMembers()
    this.emitter.emit('change')
  }

  setFinished(finished = true): void {
    this.finishedFlag = finished
    this.persistRuntime()
    this.emitter.emit('change')
  }

  persistMembers(): void {
    persistMembersToDisk(this.membersFile, this.titleValue, this.mutableState.membersMap)
  }

  persistRuntime(): void {
    persistRuntimeToDisk(
      this.runtimeFile,
      this.swarmId,
      this.mutableState.createdAt,
      this.finishedFlag,
      this.mutableState.membersMap,
    )
  }

  coordinator(): SwarmMemberRecord | null {
    return this.member('coordinator')
  }

  member(name: string): SwarmMemberRecord | null {
    return this.mutableState.membersMap.get(name.toLowerCase()) ?? null
  }

  allMembers(): readonly SwarmMemberRecord[] {
    return [...this.mutableState.membersMap.values()]
  }

  memberNames(): readonly string[] {
    return [...this.mutableState.membersMap.keys()]
  }

  workers(options: { readonly includeKilled?: boolean } = {}): readonly SwarmMemberRecord[] {
    const includeKilled = options.includeKilled === true
    return [...this.mutableState.membersMap.values()].filter(
      (m) => m.role !== 'coordinator' && (includeKilled || !m.killed),
    )
  }

  liveWorkers(): readonly SwarmMemberRecord[] {
    return this.workers({ includeKilled: false })
  }

  liveWorkerCount(): number {
    return this.liveWorkers().length
  }

  homeChannelOf(memberOrName: SwarmMemberRecord | string): string {
    return homeChannelOfMember(
      this.mutableState.membersMap,
      this.mutableState.channelsMap,
      memberOrName,
    )
  }

  isPaused(memberOrName: SwarmMemberRecord | string): boolean {
    const member = typeof memberOrName === 'string' ? this.member(memberOrName) : memberOrName
    return member !== null && member.paused
  }

  setPaused(name: string, paused: boolean): void {
    setBoardMemberPaused(this.mutableState, name, paused)
  }

  addMember(input: AddMemberInput): SwarmMemberRecord {
    return addBoardMember(this.mutableState, input)
  }

  removePendingMember(name: string): void {
    removePendingBoardMember(this.mutableState, name)
  }

  updateMember(
    name: string,
    patch: Partial<Omit<MutableMemberRecord, 'name'>>,
    options: { readonly persist?: boolean } = {},
  ): SwarmMemberRecord {
    return updateBoardMember(this.mutableState, name, patch, options)
  }

  markRead(name: string, seq: number): void {
    markBoardRead(this.mutableState, name, seq)
  }

  markSeen(name: string, seq: number): void {
    markBoardSeen(this.mutableState, name, seq)
  }

  markParkBlocked(name: string, seq: number): void {
    markBoardParkBlocked(this.mutableState, name, seq)
  }

  validateName(name: string): void {
    validateMemberName(name)
  }

  validateAdd(
    name: string,
    options: { readonly by?: string; readonly maxLiveWorkers?: number } = {},
  ): void {
    validateMemberAdd(this.mutableState.membersMap, this.liveWorkerCount(), name, options)
  }

  validateChannelName(channel: string): string {
    return validateChannelNameInput(channel)
  }

  validatePost(input: ValidatePostInput): { readonly body: string; readonly channel: string } {
    return validatePostInput(
      this.mutableState.membersMap,
      this.mutableState.channelsMap,
      (member) => this.homeChannelOf(member),
      input,
    )
  }

  posts(): readonly BoardPostRecord[] {
    return postsFromMessages(this.messages)
  }

  decorateMessage(msg: BoardPostRecord): DecoratedBoardMessage {
    return decorateBoardMessage(this.mutableState, msg)
  }

  async append(input: AppendPostInput): Promise<AppendPostResult> {
    return this.withLock(() => appendBoardPost(this.mutableState, input))
  }

  async postSystem(text: string, channel = 'main'): Promise<AppendPostResult> {
    return this.append({ agent: 'system', text, channel, system: true })
  }

  visibleTo(
    memberOrName: SwarmMemberRecord | string,
    options: { readonly channel?: string | null } = {},
  ): readonly DecoratedBoardMessage[] {
    return visibleMessagesForMember(this.mutableState, memberOrName, options)
  }

  concerns(
    member: SwarmMemberRecord | null | undefined,
    msg: BoardPostRecord | DecoratedBoardMessage | null | undefined,
    options: { readonly mentionsOnly?: boolean } = {},
  ): boolean {
    return messageConcernsMember(this.mutableState, member, msg, options)
  }

  read(memberName: string, options: ReadBoardOptions = {}): ReadBoardResult {
    return readMemberBoard(this.mutableState, memberName, options, (name, seq) => {
      this.markRead(name, seq)
    })
  }

  lastPostOf(name: string): BoardPostRecord | null {
    return lastPostOfMember(this.messages, name)
  }

  stateOf(member: SwarmMemberRecord | null | undefined): SwarmMemberState {
    return memberStateOf(member)
  }

  parkedOn(member: SwarmMemberRecord | null | undefined): string {
    return memberParkedOn(member)
  }

  status(): SwarmStatusSnapshot {
    return buildStatusSnapshot(this.mutableState)
  }

  hasChannel(name: string): boolean {
    return this.mutableState.channelsMap.has(name.toLowerCase())
  }

  getChannel(name: string): SwarmChannelInfo | null {
    return getChannelInfo(this.mutableState.channelsMap, name)
  }

  createChannel(input: ChannelCreateInput): SwarmChannelInfo {
    return createChannelRecord(this.mutableState, input)
  }

  archiveChannel(input: { readonly name: string; readonly by?: string }): SwarmChannelInfo {
    return archiveChannelRecord(this.mutableState, input)
  }

  subscribe(input: ChannelSubscriptionInput): SwarmMemberRecord {
    return subscribeMemberToChannel(this.mutableState, input)
  }

  unsubscribe(input: ChannelSubscriptionInput): SwarmMemberRecord {
    return unsubscribeMemberFromChannel(this.mutableState, input)
  }

  listChannels(): readonly SwarmChannelInfo[] {
    return listChannelInfos(this.mutableState.channelsMap, this.mutableState.membersMap)
  }

  graph(): SwarmGraphSnapshot {
    return buildGraphSnapshot(this.mutableState)
  }

  snapshot(): BoardSnapshot {
    return buildBoardSnapshot(this.mutableState)
  }

  projectionSummary(): SwarmProjectionSnapshot {
    return buildProjectionSummary(this.mutableState)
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

  private async withLock<T>(task: () => T | Promise<T>): Promise<T> {
    const run = this.lock.then(task, task)
    this.lock = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }
}

export async function createBoard(options: BoardOptions): Promise<Board> {
  const board = new Board(options)
  board.persistMembers()
  board.persistRuntime()
  return board
}
