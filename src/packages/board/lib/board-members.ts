import { join, resolve } from 'node:path'
import {
  parseMentions,
  type BoardPostRecord,
  type BoardRecord,
  type NativeMembersFile,
  type RuntimeStateFile,
  type SwarmMemberRecord,
} from '#protocol'
import { appendJsonLine, ensureDir, nowIso, readJson, readJsonLines } from './fs-store.ts'
import {
  NATIVE_KEY_SET,
  persistBoardDiskState,
  persistMembersToDisk,
  persistRuntimeToDisk,
  type AddMemberInput,
  type AppendPostInput,
  type AppendPostResult,
  type BoardMutableState,
  type BoardOptions,
  type InternalChannelState,
  type MutableMemberRecord,
} from './board-types.ts'
import { validatePostInput } from './board-validation.ts'
import { homeChannelOfMember, rebuildChannelsFromLog } from './board-channels.ts'
import { decorateBoardMessage } from './board-queries.ts'

export interface InitializedBoardDisk {
  readonly dir: string
  readonly swarmId: string
  readonly workspaceRoot: string
  readonly boardFile: string
  readonly membersFile: string
  readonly runtimeFile: string
  readonly viewFile: string
  readonly messages: BoardRecord[]
  readonly head: number
  readonly title: string
  readonly createdAt: string
  readonly finished: boolean
  readonly membersMap: Map<string, MutableMemberRecord>
  readonly channelsMap: Map<string, InternalChannelState>
}

export function initializeBoardDisk(options: BoardOptions): InitializedBoardDisk {
  const dir = resolve(options.dir)
  const swarmId = options.swarmId ?? (dir.split('/').pop() || 'swarm')
  const workspaceRoot = resolve(options.workspaceRoot ?? process.cwd())
  const boardFile = join(dir, 'board.jsonl')
  const membersFile = join(dir, 'members.json')
  const runtimeFile = join(dir, 'runtime.json')
  const viewFile = join(dir, 'swarm_view', 'view.json')

  ensureDir(dir)
  const messages = readJsonLines<BoardRecord>(boardFile)
  const head = messages.reduce((max, record) => Math.max(max, Number(record.seq) || 0), 0)

  const diskRoster = readJson<NativeMembersFile>(membersFile, { title: '', members: {} })
  const diskRuntime = readJson<RuntimeStateFile>(runtimeFile, {
    swarm_id: swarmId,
    created_at: nowIso(),
    finished: false,
    members: {},
  })

  const membersMap = new Map<string, MutableMemberRecord>()
  const channelsMap = new Map<string, InternalChannelState>()
  hydrateMembersFromDisk(membersMap, diskRoster, diskRuntime, workspaceRoot)
  rebuildChannelsFromLog(messages, channelsMap, membersMap)

  return {
    dir,
    swarmId,
    workspaceRoot,
    boardFile,
    membersFile,
    runtimeFile,
    viewFile,
    messages,
    head,
    title: diskRoster.title,
    createdAt: diskRuntime.created_at,
    finished: Boolean(diskRuntime.finished),
    membersMap,
    channelsMap,
  }
}

function hydrateMembersFromDisk(
  membersMap: Map<string, MutableMemberRecord>,
  diskRoster: NativeMembersFile,
  diskRuntime: RuntimeStateFile,
  workspaceRoot: string,
): void {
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
      workspace: rt?.workspace ?? { kind: 'inherit', path: workspaceRoot, owned: false },
      boardToolsUnlocked: Boolean(rt?.boardToolsUnlocked),
      step_count: Number(rt?.step_count) || 0,
      created_at: rt?.created_at ?? now,
      updated_at: rt?.updated_at ?? now,
      ...(rt?.dsh_subagent_name !== undefined ? { dsh_subagent_name: rt.dsh_subagent_name } : {}),
      ...(rt?.dsh_session_id !== undefined ? { dsh_session_id: rt.dsh_session_id } : {}),
    }
    membersMap.set(lower, hydrated)
  }
}

export function addBoardMember(state: BoardMutableState, input: AddMemberInput): SwarmMemberRecord {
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
    workspace: input.workspace ?? { kind: 'inherit', path: state.workspaceRoot, owned: false },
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
  state.membersMap.set(lower, created)
  persistBoardDiskState(state)
  state.emitter.emit('change')
  return created
}

export function removePendingBoardMember(state: BoardMutableState, name: string): void {
  const lower = name.toLowerCase()
  const current = state.membersMap.get(lower)
  if (current === undefined || current.killed) return
  state.membersMap.delete(lower)
  persistBoardDiskState(state)
  state.emitter.emit('change')
}

export function updateBoardMember(
  state: BoardMutableState,
  name: string,
  patch: Partial<Omit<MutableMemberRecord, 'name'>>,
  options: { readonly persist?: boolean } = {},
): SwarmMemberRecord {
  const member = state.membersMap.get(name.toLowerCase())
  if (member === undefined) {
    throw new Error(`no swarm member named ${JSON.stringify(name)}`)
  }
  Object.assign(member, patch, { updated_at: nowIso() })
  if (options.persist !== false) {
    const touchesNative = Object.keys(patch).some((key) => NATIVE_KEY_SET.has(key))
    if (touchesNative) {
      persistMembersToDisk(state.membersFile, state.getTitle(), state.membersMap)
    }
    persistRuntimeToDisk(
      state.runtimeFile,
      state.swarmId,
      state.createdAt,
      state.getFinished(),
      state.membersMap,
    )
  }
  state.emitter.emit('change')
  return member
}

export function setBoardMemberPaused(
  state: BoardMutableState,
  name: string,
  paused: boolean,
): void {
  const member = state.membersMap.get(name.toLowerCase())
  if (member === undefined) return
  member.paused = paused
  member.updated_at = nowIso()
  persistRuntimeToDisk(
    state.runtimeFile,
    state.swarmId,
    state.createdAt,
    state.getFinished(),
    state.membersMap,
  )
}

export function markBoardRead(state: BoardMutableState, name: string, seq: number): void {
  const member = state.membersMap.get(name.toLowerCase())
  if (member === undefined) return
  const next = Math.max(member.last_read_seq, Number(seq) || 0)
  if (next !== member.last_read_seq) {
    member.last_read_seq = next
    member.updated_at = nowIso()
    persistBoardDiskState(state)
  }
}

export function markBoardSeen(state: BoardMutableState, name: string, seq: number): void {
  const member = state.membersMap.get(name.toLowerCase())
  if (member === undefined) return
  const next = Math.max(member.last_nudged_seq, Number(seq) || 0)
  if (next !== member.last_nudged_seq) {
    member.last_nudged_seq = next
    member.updated_at = nowIso()
    persistBoardDiskState(state)
  }
}

export function markBoardParkBlocked(state: BoardMutableState, name: string, seq: number): void {
  const member = state.membersMap.get(name.toLowerCase())
  if (member === undefined) return
  member.last_park_blocked_seq = Math.max(member.last_park_blocked_seq, Number(seq) || 0)
  member.updated_at = nowIso()
  persistBoardDiskState(state)
}

export function appendBoardPost(
  state: BoardMutableState,
  input: AppendPostInput,
): AppendPostResult {
  let body: string
  let chName: string
  if (input.system === true) {
    body = input.text
    chName = (input.channel ?? 'main').toLowerCase()
    if (body.trim().length === 0) {
      throw new Error('the message to post is empty')
    }
    if (!state.channelsMap.has(chName)) {
      throw new Error(`channel ${JSON.stringify(chName)} does not exist`)
    }
  } else {
    const validated = validatePostInput(
      state.membersMap,
      state.channelsMap,
      (member) => homeChannelOfMember(state.membersMap, state.channelsMap, member),
      {
        agent: input.agent,
        text: input.text,
        ...(input.channel !== undefined ? { channel: input.channel } : {}),
      },
    )
    body = validated.body
    chName = validated.channel
  }

  const parsed = parseMentions(body, {
    roster: [...state.membersMap.keys()],
    channels: state.channelsMap.keys(),
  })
  if (parsed.placeholders.length > 0) {
    const firstPlaceholder = parsed.placeholders[0] ?? 'placeholder'
    throw new Error(
      `refusing placeholder mention @${firstPlaceholder}: address a real member by name, or use @all`,
    )
  }

  const seq = state.getHead() + 1
  const record: BoardPostRecord = {
    seq,
    agent: input.system === true ? 'system' : input.agent.toLowerCase(),
    text: body,
    time: nowIso(),
    ...(chName !== 'main' ? { channel: chName } : {}),
  }

  appendJsonLine(state.boardFile, record)
  state.messages.push(record)
  state.setHead(seq)
  const decorated = decorateBoardMessage(state, record)
  state.emitter.emit('post', decorated)
  state.emitter.emit('change')
  return {
    seq,
    message: decorated,
    warnings: parsed.unknown.map((unknownName) => `unknown or inactive member @${unknownName}`),
  }
}
