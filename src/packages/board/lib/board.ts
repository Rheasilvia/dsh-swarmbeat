import { EventEmitter } from 'node:events'
import { join, resolve } from 'node:path'
import {
  addressesChannel,
  addressesMember,
  isMonitorName,
  isNarratorName,
  isValidChannelName,
  isValidMemberName,
  NATIVE_MEMBER_KEYS,
  parseMentions,
  seesAllChannels,
  SWARM_DEFAULT_PAGE_BYTES,
  SWARM_MAX_LIVE_WORKERS_DEFAULT,
  SWARM_MAX_POST_BYTES,
  SWARM_TITLE_MAX_CHARS,
  SWARM_TOPIC_MAX_CHARS,
  type BoardControlOperation,
  type BoardControlRecord,
  type BoardPostRecord,
  type BoardRecord,
  type DecoratedBoardMessage,
  type NativeMemberRecord,
  type NativeMembersFile,
  type ParsedMentions,
  type RuntimeMemberRecord,
  type RuntimeStateFile,
  type SwarmChannelInfo,
  type SwarmGraphSnapshot,
  type SwarmLatestPostSummary,
  type SwarmMemberRecord,
  type SwarmMemberRole,
  type SwarmMemberState,
  type SwarmMemberView,
  type SwarmProjectionSnapshot,
  type SwarmStatusSnapshot,
  type SwarmWakeMode,
  type WorkspaceDescriptor,
} from '../../protocol/index.ts'
import { parseSwarmOverviewView, type SwarmOverviewView } from '../../protocol/view-schema.ts'
import {
  appendJsonLine,
  byteLength,
  ensureDir,
  fitMessages,
  nowIso,
  readJson,
  readJsonLines,
  writeJsonAtomic,
} from './fs-store.ts'

export interface BoardOptions {
  readonly dir: string
  readonly swarmId?: string
  readonly workspaceRoot?: string
}

export interface AddMemberInput {
  readonly name: string
  readonly role?: SwarmMemberRole
  readonly conversation_id?: string | null
  readonly model?: string
  readonly desired_state?: string
  readonly desired_model?: string
  readonly applied_model?: string
  readonly phase?: string
  readonly wake_mode?: SwarmWakeMode
  readonly wait_since?: number
  readonly last_read_seq?: number
  readonly last_nudged_seq?: number
  readonly last_park_blocked_seq?: number
  readonly killed?: boolean
  readonly channels?: readonly string[]
  readonly added_by?: string | null
  readonly status?: RuntimeMemberRecord['status']
  readonly paused?: boolean
  readonly finished?: boolean
  readonly workspace?: WorkspaceDescriptor | null
  readonly fork_of?: string | null
  readonly boardToolsUnlocked?: boolean
  readonly step_count?: number
  readonly dsh_subagent_name?: string
  readonly dsh_session_id?: string
}

export interface MutableMemberRecord {
  name: string
  role: SwarmMemberRole
  conversation_id: string | null
  model: string
  desired_state: string
  desired_model: string
  applied_model: string
  phase: string
  wake_mode: SwarmWakeMode
  wait_since: number
  last_read_seq: number
  last_nudged_seq: number
  last_park_blocked_seq: number
  killed: boolean
  channels: string[]
  added_by: string | null
  status: RuntimeMemberRecord['status']
  paused: boolean
  finished: boolean
  workspace: WorkspaceDescriptor | null
  fork_of: string | null
  boardToolsUnlocked: boolean
  step_count: number
  created_at: string
  updated_at: string
  dsh_subagent_name?: string
  dsh_session_id?: string
  sees_all_channels?: boolean
  board_tools_unlock_pending?: boolean
}

export interface AppendPostInput {
  readonly agent: string
  readonly text: string
  readonly channel?: string | null
  readonly system?: boolean
}

export interface AppendPostResult {
  readonly seq: number
  readonly message: DecoratedBoardMessage
  readonly warnings: readonly string[]
}

export interface ReadBoardOptions {
  readonly since?: number | null
  readonly limit?: number
  readonly seqs?: readonly number[] | null
  readonly channel?: string | null
  readonly maxBytes?: number
  readonly advance?: boolean
}

export interface ReadBoardResult {
  readonly messages: readonly DecoratedBoardMessage[]
  readonly head: number
  readonly tail_from_seq: number
  readonly trimmed: boolean
  readonly note: string | null
}

export interface BoardSnapshot {
  readonly swarm_id: string
  readonly title: string
  readonly finished: boolean
  readonly head: number
  readonly created_at: string
  readonly killedCount: number
  readonly counts: SwarmStatusSnapshot['counts']
  readonly members: readonly SwarmMemberView[]
  readonly channels: readonly SwarmChannelInfo[]
}

interface InternalChannelState {
  name: string
  topic: string
  created_by: string
  archived: boolean
  default: boolean
}

function summarizePostText(text: string): string {
  const firstLine =
    text
      .split(/\r?\n/u)
      .map((line) => line.replace(/\s+/gu, ' ').trim())
      .find((line) => line.length > 0) ?? ''
  if (firstLine.length <= 140) return firstLine
  return `${firstLine.slice(0, 139)}…`
}

const NATIVE_KEY_SET = new Set<string>(NATIVE_MEMBER_KEYS)

function isControlRecord(record: BoardRecord): record is BoardControlRecord {
  return 'control' in record
}

function isAuxiliaryRoleName(member: SwarmMemberRecord | null | undefined): boolean {
  if (member === null || member === undefined) return false
  if (member.role === 'narrator' || member.role === 'monitor') return true
  const lower = member.name.toLowerCase()
  return isNarratorName(lower) || isMonitorName(lower)
}

function pickNativeMember(member: MutableMemberRecord): NativeMemberRecord {
  return {
    conversation_id: member.conversation_id ?? null,
    model: member.model,
    role: member.role,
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
    boardToolsUnlocked: Boolean(member.boardToolsUnlocked),
    step_count: Number(member.step_count) || 0,
    created_at: member.created_at,
    updated_at: member.updated_at,
    ...(member.dsh_subagent_name !== undefined
      ? { dsh_subagent_name: member.dsh_subagent_name }
      : {}),
    ...(member.dsh_session_id !== undefined ? { dsh_session_id: member.dsh_session_id } : {}),
  }
}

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
  private readonly membersMap = new Map<string, MutableMemberRecord>()
  private readonly channelsMap = new Map<string, InternalChannelState>()
  private readonly createdAt: string
  private finishedFlag: boolean

  constructor(options: BoardOptions) {
    this.dir = resolve(options.dir)
    this.swarmId = options.swarmId ?? (this.dir.split('/').pop() || 'swarm')
    this.workspaceRoot = resolve(options.workspaceRoot ?? process.cwd())
    this.boardFile = join(this.dir, 'board.jsonl')
    this.membersFile = join(this.dir, 'members.json')
    this.runtimeFile = join(this.dir, 'runtime.json')
    this.viewFile = join(this.dir, 'swarm_view', 'view.json')

    ensureDir(this.dir)
    this.messages = readJsonLines<BoardRecord>(this.boardFile)
    this.head = this.messages.reduce((max, record) => Math.max(max, Number(record.seq) || 0), 0)

    const diskRoster = readJson<NativeMembersFile>(this.membersFile, { title: '', members: {} })
    const diskRuntime = readJson<RuntimeStateFile>(this.runtimeFile, {
      swarm_id: this.swarmId,
      created_at: nowIso(),
      finished: false,
      members: {},
    })

    this.titleValue = diskRoster.title
    this.createdAt = diskRuntime.created_at
    this.finishedFlag = Boolean(diskRuntime.finished)

    const allNames = new Set<string>([
      ...Object.keys(diskRoster.members),
      ...Object.keys(diskRuntime.members),
    ])
    for (const rawName of allNames) {
      const lower = rawName.toLowerCase()
      const nat = diskRoster.members[rawName]
      const rt = diskRuntime.members[rawName]
      const now = nowIso()
      const hydrated: MutableMemberRecord = {
        name: lower,
        conversation_id: nat?.conversation_id ?? null,
        model: nat?.model ?? '',
        role: nat?.role ?? 'worker',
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
        phase: nat?.phase ?? 'starting',
        status: rt?.status ?? 'starting',
        paused: Boolean(rt?.paused),
        finished: Boolean(rt?.finished),
        fork_of: rt?.fork_of ?? null,
        workspace: rt?.workspace ?? { kind: 'inherit', path: this.workspaceRoot, owned: false },
        boardToolsUnlocked: Boolean(rt?.boardToolsUnlocked),
        step_count: Number(rt?.step_count) || 0,
        created_at: rt?.created_at ?? now,
        updated_at: rt?.updated_at ?? now,
        ...(rt?.dsh_subagent_name !== undefined ? { dsh_subagent_name: rt.dsh_subagent_name } : {}),
        ...(rt?.dsh_session_id !== undefined ? { dsh_session_id: rt.dsh_session_id } : {}),
      }
      this.membersMap.set(lower, hydrated)
    }

    this.rebuildChannelsFromLog()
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

  persistRuntime(): void {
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

  coordinator(): SwarmMemberRecord | null {
    return this.member('coordinator')
  }

  member(name: string): SwarmMemberRecord | null {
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

  homeChannelOf(memberOrName: SwarmMemberRecord | string): string {
    const member = typeof memberOrName === 'string' ? this.member(memberOrName) : memberOrName
    if (member === null) return 'main'
    for (const chName of member.channels) {
      const ch = this.channelsMap.get(chName.toLowerCase())
      if (ch !== undefined && !ch.archived) return ch.name
    }
    return 'main'
  }

  isPaused(memberOrName: SwarmMemberRecord | string): boolean {
    const member = typeof memberOrName === 'string' ? this.member(memberOrName) : memberOrName
    return member !== null && member.paused
  }

  setPaused(name: string, paused: boolean): void {
    const member = this.membersMap.get(name.toLowerCase())
    if (member === undefined) return
    member.paused = paused
    member.updated_at = nowIso()
    this.persistRuntime()
  }

  addMember(input: AddMemberInput): SwarmMemberRecord {
    const lower = input.name.toLowerCase()
    const now = nowIso()
    const created: MutableMemberRecord = {
      name: lower,
      role: input.role ?? 'worker',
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
    this.persistMembers()
    this.persistRuntime()
    this.emitter.emit('change')
    return created
  }

  removePendingMember(name: string): void {
    const lower = name.toLowerCase()
    const current = this.membersMap.get(lower)
    if (current === undefined || current.killed) return
    this.membersMap.delete(lower)
    this.persistMembers()
    this.persistRuntime()
    this.emitter.emit('change')
  }

  updateMember(
    name: string,
    patch: Partial<Omit<MutableMemberRecord, 'name'>>,
    options: { readonly persist?: boolean } = {},
  ): SwarmMemberRecord {
    const member = this.membersMap.get(name.toLowerCase())
    if (member === undefined) {
      throw new Error(`no swarm member named ${JSON.stringify(name)}`)
    }
    Object.assign(member, patch, { updated_at: nowIso() })
    if (options.persist !== false) {
      const touchesNative = Object.keys(patch).some((key) => NATIVE_KEY_SET.has(key))
      if (touchesNative) this.persistMembers()
      this.persistRuntime()
    }
    this.emitter.emit('change')
    return member
  }

  markRead(name: string, seq: number): void {
    const member = this.membersMap.get(name.toLowerCase())
    if (member === undefined) return
    const next = Math.max(member.last_read_seq, Number(seq) || 0)
    if (next !== member.last_read_seq) {
      member.last_read_seq = next
      member.updated_at = nowIso()
      this.persistMembers()
      this.persistRuntime()
    }
  }

  markSeen(name: string, seq: number): void {
    const member = this.membersMap.get(name.toLowerCase())
    if (member === undefined) return
    const next = Math.max(member.last_nudged_seq, Number(seq) || 0)
    if (next !== member.last_nudged_seq) {
      member.last_nudged_seq = next
      member.updated_at = nowIso()
      this.persistMembers()
      this.persistRuntime()
    }
  }

  markParkBlocked(name: string, seq: number): void {
    const member = this.membersMap.get(name.toLowerCase())
    if (member === undefined) return
    member.last_park_blocked_seq = Math.max(member.last_park_blocked_seq, Number(seq) || 0)
    member.updated_at = nowIso()
    this.persistMembers()
    this.persistRuntime()
  }

  validateName(name: string): void {
    if (!isValidMemberName(name)) {
      throw new Error(
        `invalid worker name ${JSON.stringify(name)}: use lowercase letters, digits, - or _, starting with a letter or digit, at most 24 characters; "all", "coordinator", and "coordinator-*" are reserved`,
      )
    }
  }

  validateAdd(
    name: string,
    options: { readonly by?: string; readonly maxLiveWorkers?: number } = {},
  ): void {
    this.validateName(name)
    if (this.member(name) !== null) {
      throw new Error(
        `the swarm already has a member named ${JSON.stringify(name)}; killed names cannot be reused`,
      )
    }
    const cap = options.maxLiveWorkers ?? SWARM_MAX_LIVE_WORKERS_DEFAULT
    if (cap > 0 && this.liveWorkerCount() >= cap) {
      throw new Error(
        `cannot add worker(s): swarm already has ${String(this.liveWorkerCount())} live worker(s) (limit ${String(cap)}); kill a finished worker to free a slot`,
      )
    }
    const adderName = options.by ?? 'coordinator'
    const adder = this.member(adderName)
    if (adder === null || adder.killed) {
      throw new Error(`member ${JSON.stringify(adderName)} cannot add workers`)
    }
  }

  validateChannelName(channel: string): string {
    const lower = channel.toLowerCase()
    if (!isValidChannelName(lower)) {
      throw new Error(
        `invalid channel ${JSON.stringify(channel)}: lowercase, starting with a letter, up to 24 of a-z, 0-9 and -; not main, all or here`,
      )
    }
    return lower
  }

  validatePost(input: {
    readonly agent: string
    readonly text: string
    readonly channel?: string | null
  }): { readonly body: string; readonly channel: string } {
    const author = this.member(input.agent)
    if (author === null) {
      throw new Error(`no swarm member named ${JSON.stringify(input.agent)}`)
    }
    if (author.killed) {
      throw new Error(`member ${JSON.stringify(input.agent)} has been killed`)
    }
    const body = input.text
    if (body.trim().length === 0) {
      throw new Error('the message to post is empty')
    }
    const bytes = byteLength(body)
    if (bytes > SWARM_MAX_POST_BYTES) {
      throw new Error(
        `message is ${String(bytes)} bytes; the limit is ${String(SWARM_MAX_POST_BYTES)}`,
      )
    }
    const chName = (input.channel ?? this.homeChannelOf(author)).toLowerCase()
    const ch = this.channelsMap.get(chName)
    if (ch === undefined) {
      throw new Error(`channel ${JSON.stringify(chName)} does not exist`)
    }
    if (ch.archived) {
      throw new Error(`channel ${JSON.stringify(chName)} is archived`)
    }
    return { body, channel: chName }
  }

  posts(): readonly BoardPostRecord[] {
    return this.messages.filter((record): record is BoardPostRecord => !isControlRecord(record))
  }

  decorateMessage(msg: BoardPostRecord): DecoratedBoardMessage {
    const seq = Number(msg.seq) || 0
    const parsed = parseMentions(msg.text, {
      roster: this.memberNames(),
      channels: this.channelsMap.keys(),
      acceptUnknownChannels: true,
    })
    const mentions = [...parsed.names]
    const channelMentions: string[] = []
    const viaSet = new Set<string>()
    for (const chName of parsed.channels) {
      if (!this.isChannelActiveAt(chName, seq)) continue
      channelMentions.push(chName)
      for (const member of this.membersMap.values()) {
        if (member.killed || member.name === msg.agent || mentions.includes(member.name)) {
          continue
        }
        if (seesAllChannels(member) || this.channelsForMemberAt(member, seq).includes(chName)) {
          viaSet.add(member.name)
        }
      }
    }
    return {
      seq: msg.seq,
      agent: msg.agent,
      text: msg.text,
      time: msg.time,
      channel: msg.channel ?? 'main',
      mentions,
      ...(parsed.all ? { all: true as const } : {}),
      ...(channelMentions.length > 0
        ? {
            channel_mentions: channelMentions,
            via_channel: [...viaSet],
          }
        : {}),
    }
  }

  async append(input: AppendPostInput): Promise<AppendPostResult> {
    return this.withLock(() => {
      let body: string
      let chName: string
      if (input.system === true) {
        body = input.text
        chName = (input.channel ?? 'main').toLowerCase()
        if (body.trim().length === 0) {
          throw new Error('the message to post is empty')
        }
        if (!this.channelsMap.has(chName)) {
          throw new Error(`channel ${JSON.stringify(chName)} does not exist`)
        }
      } else {
        const validated = this.validatePost({
          agent: input.agent,
          text: input.text,
          ...(input.channel !== undefined ? { channel: input.channel } : {}),
        })
        body = validated.body
        chName = validated.channel
      }

      const parsed = parseMentions(body, {
        roster: this.memberNames(),
        channels: this.channelsMap.keys(),
      })
      if (parsed.placeholders.length > 0) {
        const firstPlaceholder = parsed.placeholders[0] ?? 'placeholder'
        throw new Error(
          `refusing placeholder mention @${firstPlaceholder}: address a real member by name, or use @all`,
        )
      }

      const seq = this.head + 1
      const record: BoardPostRecord = {
        seq,
        agent: input.system === true ? 'system' : input.agent.toLowerCase(),
        text: body,
        time: nowIso(),
        ...(chName !== 'main' ? { channel: chName } : {}),
      }

      appendJsonLine(this.boardFile, record)
      this.messages.push(record)
      this.head = seq
      const decorated = this.decorateMessage(record)
      this.emitter.emit('post', decorated)
      this.emitter.emit('change')
      return {
        seq,
        message: decorated,
        warnings: parsed.unknown.map((unknownName) => `unknown or inactive member @${unknownName}`),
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
    const view = options.channel ?? ''
    const allPosts = this.posts()
    if (view === '*') {
      return allPosts.map((msg) => this.decorateMessage(msg))
    }
    if (view.length > 0) {
      const targetChannel = view.toLowerCase()
      return allPosts
        .filter((msg) => (msg.channel ?? 'main') === targetChannel)
        .map((msg) => this.decorateMessage(msg))
    }
    const member = typeof memberOrName === 'string' ? this.member(memberOrName) : memberOrName
    if (member === null) return []
    if (seesAllChannels(member)) {
      return allPosts.map((msg) => this.decorateMessage(msg))
    }
    const parsedCache = new Map<number, ParsedMentions>()
    return allPosts
      .filter((msg) => {
        const ch = msg.channel ?? 'main'
        if (ch === 'main' || msg.agent === member.name) return true
        const seq = Number(msg.seq) || 0
        const subscribed = new Set(this.channelsForMemberAt(member, seq))
        if (subscribed.has(ch)) return true
        let parsed = parsedCache.get(seq)
        if (parsed === undefined) {
          parsed = parseMentions(msg.text, {
            roster: this.memberNames(),
            channels: this.channelsMap.keys(),
            acceptUnknownChannels: true,
          })
          parsedCache.set(seq, parsed)
        }
        if (addressesMember(parsed, member)) return true
        const activeParsed: ParsedMentions = {
          ...parsed,
          channels: parsed.channels.filter((chName) => this.isChannelActiveAt(chName, seq)),
        }
        return addressesChannel(activeParsed, { ...member, channels: [...subscribed] })
      })
      .map((msg) => this.decorateMessage(msg))
  }

  concerns(
    member: SwarmMemberRecord | null | undefined,
    msg: BoardPostRecord | DecoratedBoardMessage | null | undefined,
    options: { readonly mentionsOnly?: boolean } = {},
  ): boolean {
    if (member === null || member === undefined || msg === null || msg === undefined) {
      return false
    }
    if (msg.agent === member.name) return false
    const mentionsOnly = options.mentionsOnly !== false
    const seq = Number(msg.seq) || 0
    const parsed = parseMentions(msg.text, {
      roster: this.memberNames(),
      channels: this.channelsMap.keys(),
      acceptUnknownChannels: true,
    })
    if (addressesMember(parsed, member)) return true
    const activeChannels = parsed.channels.filter((chName) => this.isChannelActiveAt(chName, seq))
    if (addressesChannel({ ...parsed, channels: activeChannels }, member)) return true
    if (seesAllChannels(member)) {
      return !mentionsOnly
    }
    if (mentionsOnly) return false
    const ch = msg.channel ?? 'main'
    if (ch === 'main') return true
    return this.channelsForMemberAt(member, seq).includes(ch)
  }

  read(memberName: string, options: ReadBoardOptions = {}): ReadBoardResult {
    const member = this.member(memberName)
    if (member === null) {
      throw new Error(`no swarm member named ${JSON.stringify(memberName)}`)
    }
    const visible = this.visibleTo(member, {
      ...(options.channel !== undefined ? { channel: options.channel } : {}),
    })
    const limit = Math.max(1, Number(options.limit) || 20)
    const maxBytes = options.maxBytes ?? SWARM_DEFAULT_PAGE_BYTES
    let chosen: readonly DecoratedBoardMessage[]

    if (Array.isArray(options.seqs)) {
      const wanted = new Set(options.seqs.map(Number))
      chosen = visible.filter((msg) => wanted.has(msg.seq))
    } else if (options.since !== null && options.since !== undefined) {
      const sinceSeq = Number(options.since)
      chosen = visible
        .filter((msg) => msg.seq > sinceSeq)
        .sort((left, right) => left.seq - right.seq)
        .slice(0, limit)
    } else {
      chosen = visible.slice(-limit)
    }

    const fit = fitMessages(chosen, maxBytes)
    const returned = fit.messages
    const lastReturned = returned[returned.length - 1]
    const tailFromSeq = lastReturned !== undefined ? lastReturned.seq : Number(options.since) || 0
    if (options.advance !== false && returned.length > 0) {
      this.markRead(memberName, tailFromSeq)
    }
    return {
      messages: returned,
      head: this.head,
      tail_from_seq: tailFromSeq,
      trimmed: fit.trimmed,
      note: fit.trimmed
        ? `page trimmed to fit ${String(maxBytes)} bytes; read on from #${String(tailFromSeq)} with since=${String(tailFromSeq)}`
        : null,
    }
  }

  lastPostOf(name: string): BoardPostRecord | null {
    const target = name.toLowerCase()
    for (let index = this.messages.length - 1; index >= 0; index--) {
      const msg = this.messages[index]
      if (msg !== undefined && !isControlRecord(msg) && msg.agent === target) {
        return msg
      }
    }
    return null
  }

  stateOf(member: SwarmMemberRecord | null | undefined): SwarmMemberState {
    if (member === null || member === undefined) return 'stopped'
    if (member.killed) return 'killed'
    if (member.status === 'working' || member.status === 'starting') return 'working'
    if (member.status === 'stopped') return 'stopped'
    return 'waiting'
  }

  parkedOn(member: SwarmMemberRecord | null | undefined): string {
    if (
      member === null ||
      member === undefined ||
      member.wake_mode === 'working' ||
      member.killed ||
      member.wait_since === 0
    ) {
      return ''
    }
    return `${member.wake_mode === 'anything' ? 'anything' : 'mentions'} after #${String(member.wait_since)}`
  }

  private toMemberView(m: MutableMemberRecord): SwarmMemberView {
    const last = this.lastPostOf(m.name)
    return {
      name: m.name,
      role: m.role,
      state: this.stateOf(m),
      status: m.status,
      paused: m.paused,
      finished: m.finished,
      parked_on: this.parkedOn(m),
      read: m.last_read_seq,
      last_post: last !== null ? `#${String(last.seq)} ${last.time}` : '—',
      model: m.model,
      channels: [...m.channels],
      home_channel: this.homeChannelOf(m),
      workspace: m.workspace,
      fork_of: m.fork_of,
      killed: m.killed,
      conversation_id: m.conversation_id,
      ...(m.dsh_session_id !== undefined ? { dsh_session_id: m.dsh_session_id } : {}),
    }
  }

  status(): SwarmStatusSnapshot {
    const allMembers = [...this.membersMap.values()]
    const killedCount = allMembers.filter((m) => m.killed).length
    const rows: SwarmMemberView[] = allMembers
      .filter((m) => !m.killed)
      .map((m) => this.toMemberView(m))
    return {
      title: this.titleValue,
      head: this.head,
      finished: this.finishedFlag,
      killedCount,
      counts: {
        members: allMembers.length,
        live: rows.length,
        waiting: rows.filter((row) => row.state === 'waiting').length,
        working: rows.filter((row) => row.state === 'working').length,
        killed: killedCount,
      },
      members: rows,
    }
  }

  hasChannel(name: string): boolean {
    return this.channelsMap.has(name.toLowerCase())
  }

  getChannel(name: string): SwarmChannelInfo | null {
    const ch = this.channelsMap.get(name.toLowerCase())
    if (ch === undefined) return null
    return {
      name: ch.name,
      topic: ch.topic,
      created_by: ch.created_by,
      archived: ch.archived,
      default: ch.default,
    }
  }

  createChannel(input: {
    readonly name: string
    readonly topic?: string
    readonly by?: string
    readonly archived?: boolean
  }): SwarmChannelInfo {
    const chName = this.validateChannelName(input.name)
    if (this.channelsMap.has(chName)) {
      throw new Error(`channel ${JSON.stringify(chName)} already exists`)
    }
    const cleanTopic = (input.topic ?? '').slice(0, SWARM_TOPIC_MAX_CHARS)
    const creator = (input.by ?? 'coordinator').toLowerCase()
    const created: InternalChannelState = {
      name: chName,
      topic: cleanTopic,
      created_by: creator,
      archived: input.archived === true,
      default: false,
    }
    this.channelsMap.set(chName, created)
    this.appendControl({
      agent: creator,
      control: { op: 'create', channel: chName, topic: cleanTopic },
    })
    if (input.archived === true) {
      this.appendControl({
        agent: creator,
        control: { op: 'archive', channel: chName },
      })
    }
    return { ...created }
  }

  archiveChannel(input: { readonly name: string; readonly by?: string }): SwarmChannelInfo {
    const chName = input.name.toLowerCase()
    const ch = this.channelsMap.get(chName)
    if (ch === undefined) {
      throw new Error(`channel ${JSON.stringify(chName)} does not exist`)
    }
    if (ch.default) {
      throw new Error('channel "main" cannot be archived')
    }
    const actor = (input.by ?? 'coordinator').toLowerCase()
    if (actor !== 'coordinator' && ch.created_by !== actor) {
      throw new Error(`only the coordinator or the channel creator can archive #${chName}`)
    }
    ch.archived = true
    this.appendControl({
      agent: actor,
      control: { op: 'archive', channel: chName },
    })
    return { ...ch }
  }

  subscribe(input: {
    readonly name?: string
    readonly channel: string
    readonly by?: string
  }): SwarmMemberRecord {
    const actor = (input.by ?? 'coordinator').toLowerCase()
    const target = (input.name ?? actor).toLowerCase()
    return this.updateChannelSubscription('subscribe', input.channel, target, actor)
  }

  unsubscribe(input: {
    readonly name?: string
    readonly channel: string
    readonly by?: string
  }): SwarmMemberRecord {
    const actor = (input.by ?? 'coordinator').toLowerCase()
    const target = (input.name ?? actor).toLowerCase()
    return this.updateChannelSubscription('unsubscribe', input.channel, target, actor)
  }

  listChannels(): readonly SwarmChannelInfo[] {
    return [...this.channelsMap.values()].map((ch) => ({
      name: ch.name,
      topic: ch.topic,
      created_by: ch.created_by,
      archived: ch.archived,
      default: ch.default,
      subscribers: [...this.membersMap.values()]
        .filter((m) => m.channels.includes(ch.name))
        .map((m) => m.name),
    }))
  }

  graph(): SwarmGraphSnapshot {
    const nodes = [...this.membersMap.values()]
      .filter((m) => !isAuxiliaryRoleName(m))
      .map((m) => ({
        id: m.name,
        role: m.role,
        state: this.stateOf(m),
      }))
    const nodeIds = new Set(nodes.map((node) => node.id))
    const edgeWeights = new Map<string, number>()

    for (const msg of this.posts()) {
      const author = this.member(msg.agent)
      if (isAuxiliaryRoleName(author)) continue
      const decorated = this.decorateMessage(msg)
      const targets = new Set<string>([...decorated.mentions, ...(decorated.via_channel ?? [])])
      if (decorated.all === true) {
        for (const id of nodeIds) {
          targets.add(id)
        }
      }
      for (const target of targets) {
        if (target === msg.agent || !nodeIds.has(target)) continue
        const key = `${msg.agent}\u0000${target}`
        edgeWeights.set(key, (edgeWeights.get(key) ?? 0) + 1)
      }
    }

    return {
      nodes,
      edges: [...edgeWeights.entries()].map(([key, weight]) => {
        const separator = key.indexOf('\u0000')
        return {
          from: key.slice(0, separator),
          to: key.slice(separator + 1),
          weight,
        }
      }),
    }
  }

  snapshot(): BoardSnapshot {
    const st = this.status()
    return {
      swarm_id: this.swarmId,
      title: this.titleValue,
      finished: this.finishedFlag,
      head: this.head,
      created_at: this.createdAt,
      killedCount: st.killedCount,
      counts: st.counts,
      members: st.members,
      channels: this.listChannels(),
    }
  }

  projectionSummary(): SwarmProjectionSnapshot {
    const st = this.status()
    const allPosts = this.posts()
    const latest = allPosts[allPosts.length - 1]
    const latestPost: SwarmLatestPostSummary | null =
      latest !== undefined
        ? {
            seq: latest.seq,
            agent: latest.agent,
            channel: latest.channel ?? 'main',
            time: latest.time,
            preview: summarizePostText(latest.text),
          }
        : null
    const projectionMembers = [...this.membersMap.values()].map((m) => this.toMemberView(m))
    return {
      swarmId: this.swarmId,
      title: this.titleValue,
      head: this.head,
      finished: this.finishedFlag,
      counts: st.counts,
      members: projectionMembers,
      channels: this.listChannels(),
      latest_post: latestPost,
    }
  }

  readOverviewView(): SwarmOverviewView | null {
    const raw = readJson<unknown>(this.viewFile, null)
    if (raw === null) return null
    return parseSwarmOverviewView(raw)
  }

  writeOverviewViewAtomic(view: SwarmOverviewView): void {
    const validated = parseSwarmOverviewView(view)
    writeJsonAtomic(this.viewFile, validated)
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

  private appendControl(input: {
    readonly agent: string
    readonly control: BoardControlOperation
  }): BoardControlRecord {
    const seq = this.head + 1
    const record: BoardControlRecord = {
      seq,
      agent: input.agent.toLowerCase(),
      time: nowIso(),
      control: input.control,
    }
    appendJsonLine(this.boardFile, record)
    this.messages.push(record)
    this.head = seq
    this.emitter.emit('change')
    return record
  }

  private rebuildChannelsFromLog(): void {
    this.channelsMap.clear()
    this.channelsMap.set('main', {
      name: 'main',
      topic: 'Everyone is a member of main.',
      created_by: 'system',
      archived: false,
      default: true,
    })

    const replayedSubscriptions = new Map<string, string[]>()
    for (const record of this.messages) {
      if (!isControlRecord(record)) continue
      const control = record.control
      const chName = control.channel.toLowerCase()
      if (control.op === 'create' && chName.length > 0 && !this.channelsMap.has(chName)) {
        this.channelsMap.set(chName, {
          name: chName,
          topic: control.topic,
          created_by: record.agent,
          archived: false,
          default: false,
        })
      } else if (control.op === 'archive' && chName.length > 0) {
        const existing = this.channelsMap.get(chName)
        if (existing === undefined) {
          this.channelsMap.set(chName, {
            name: chName,
            topic: '',
            created_by: '',
            archived: true,
            default: false,
          })
        } else {
          existing.archived = true
        }
      } else if (control.op === 'subscribe' || control.op === 'unsubscribe') {
        for (const memberName of control.members) {
          const nextArr = control.next[memberName]
          if (nextArr !== undefined) {
            replayedSubscriptions.set(memberName, [...nextArr])
          }
        }
      }
    }

    for (const [name, channels] of replayedSubscriptions.entries()) {
      const member = this.membersMap.get(name.toLowerCase())
      if (member !== undefined) {
        member.channels = channels
      }
    }
  }

  private isChannelActiveAt(chName: string, seq: number): boolean {
    const ch = this.channelsMap.get(chName)
    if (ch === undefined) return false
    let createSeq: number | null = null
    let archiveSeq: number | null = null
    for (const record of this.messages) {
      if (!isControlRecord(record)) continue
      const control = record.control
      if (control.channel.toLowerCase() !== chName) continue
      if (control.op === 'create' && createSeq === null) {
        createSeq = Number(record.seq) || 0
      }
      if (control.op === 'archive') {
        archiveSeq = Number(record.seq) || 0
      }
    }
    if (createSeq !== null && seq < createSeq) return false
    if (ch.archived) return archiveSeq !== null && seq < archiveSeq
    return true
  }

  private channelsForMemberAt(member: SwarmMemberRecord, seq: number): readonly string[] {
    let channels = [...member.channels]
    for (let index = this.messages.length - 1; index >= 0; index--) {
      const record = this.messages[index]
      if (record === undefined) continue
      if ((Number(record.seq) || 0) <= seq) break
      if (!isControlRecord(record)) continue
      const control = record.control
      if (
        (control.op === 'subscribe' || control.op === 'unsubscribe') &&
        control.members.includes(member.name)
      ) {
        const previous = control.prev[member.name]
        if (previous !== undefined) {
          channels = [...previous]
        }
      }
    }
    return channels.map((ch) => ch.toLowerCase())
  }

  private updateChannelSubscription(
    op: 'subscribe' | 'unsubscribe',
    channel: string,
    targetName: string,
    actorName: string,
  ): SwarmMemberRecord {
    const member = this.membersMap.get(targetName.toLowerCase())
    if (member === undefined) {
      throw new Error(`no swarm member named ${JSON.stringify(targetName)}`)
    }
    const chName = channel.toLowerCase()
    if (op === 'subscribe') {
      if (chName === 'main') return member
      if (!this.channelsMap.has(chName)) {
        throw new Error(`channel ${JSON.stringify(chName)} does not exist`)
      }
    }
    const prevList = [...member.channels]
    if (op === 'subscribe') {
      if (!member.channels.includes(chName)) {
        member.channels.push(chName)
      }
    } else {
      member.channels = member.channels.filter((entry) => entry !== chName)
    }
    const nextList = [...member.channels]
    member.updated_at = nowIso()

    this.appendControl({
      agent: actorName,
      control: {
        op,
        channel: chName,
        members: [member.name],
        prev: { [member.name]: prevList },
        next: { [member.name]: nextList },
      },
    })
    this.persistMembers()
    this.persistRuntime()
    return member
  }
}

export async function createBoard(options: BoardOptions): Promise<Board> {
  const board = new Board(options)
  board.persistMembers()
  board.persistRuntime()
  return board
}
