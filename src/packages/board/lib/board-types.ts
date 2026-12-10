import type { EventEmitter } from 'node:events'
import {
  isMonitorName,
  isNarratorName,
  NATIVE_MEMBER_KEYS,
  type BoardControlRecord,
  type BoardPostRecord,
  type BoardRecord,
  type DecoratedBoardMessage,
  type NativeMemberRecord,
  type NativeMembersFile,
  type RuntimeMemberRecord,
  type RuntimeStateFile,
  type SwarmChannelInfo,
  type SwarmMemberRecord,
  type SwarmMemberRole,
  type SwarmMemberView,
  type SwarmStatusSnapshot,
  type SwarmWakeMode,
  type WorkspaceDescriptor,
} from '#protocol'
import { writeJsonAtomic } from './fs-store.ts'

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

export interface InternalChannelState {
  name: string
  topic: string
  created_by: string
  archived: boolean
  default: boolean
}

export interface BoardMutableState {
  readonly swarmId: string
  readonly workspaceRoot: string
  readonly boardFile: string
  readonly membersFile: string
  readonly runtimeFile: string
  readonly createdAt: string
  readonly emitter: EventEmitter
  readonly messages: BoardRecord[]
  readonly membersMap: Map<string, MutableMemberRecord>
  readonly channelsMap: Map<string, InternalChannelState>
  getHead: () => number
  setHead: (seq: number) => void
  getTitle: () => string
  getFinished: () => boolean
}

export const NATIVE_KEY_SET = new Set<string>(NATIVE_MEMBER_KEYS)

export function summarizePostText(text: string): string {
  const firstLine =
    text
      .split(/\r?\n/u)
      .map((line) => line.replace(/\s+/gu, ' ').trim())
      .find((line) => line.length > 0) ?? ''
  if (firstLine.length <= 140) return firstLine
  return `${firstLine.slice(0, 139)}…`
}

export function isControlRecord(record: BoardRecord): record is BoardControlRecord {
  return 'control' in record
}

export function isAuxiliaryRoleName(member: SwarmMemberRecord | null | undefined): boolean {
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

export function persistMembersToDisk(
  membersFile: string,
  title: string,
  membersMap: Map<string, MutableMemberRecord>,
): void {
  const members: Record<string, NativeMemberRecord> = {}
  for (const [name, member] of membersMap.entries()) {
    members[name] = pickNativeMember(member)
  }
  const payload: NativeMembersFile = {
    title,
    members,
  }
  writeJsonAtomic(membersFile, payload)
}

export function persistRuntimeToDisk(
  runtimeFile: string,
  swarmId: string,
  createdAt: string,
  finished: boolean,
  membersMap: Map<string, MutableMemberRecord>,
): void {
  const members: Record<string, RuntimeMemberRecord> = {}
  for (const [name, member] of membersMap.entries()) {
    members[name] = pickRuntimeMember(member)
  }
  const payload: RuntimeStateFile = {
    swarm_id: swarmId,
    created_at: createdAt,
    finished,
    members,
  }
  writeJsonAtomic(runtimeFile, payload)
}

export interface ChannelCreateInput {
  readonly name: string
  readonly topic?: string
  readonly by?: string
  readonly archived?: boolean
}

export interface ChannelSubscriptionInput {
  readonly name?: string
  readonly channel: string
  readonly by?: string
}

export interface ValidatePostInput {
  readonly agent: string
  readonly text: string
  readonly channel?: string | null
}

export function persistBoardDiskState(state: BoardMutableState): void {
  persistMembersToDisk(state.membersFile, state.getTitle(), state.membersMap)
  persistRuntimeToDisk(
    state.runtimeFile,
    state.swarmId,
    state.createdAt,
    state.getFinished(),
    state.membersMap,
  )
}

export function postsFromMessages(messages: readonly BoardRecord[]): readonly BoardPostRecord[] {
  return messages.filter((record): record is BoardPostRecord => !isControlRecord(record))
}

export function createBoardMutableState(
  init: {
    readonly swarmId: string
    readonly workspaceRoot: string
    readonly boardFile: string
    readonly membersFile: string
    readonly runtimeFile: string
    readonly createdAt: string
    readonly messages: BoardRecord[]
    readonly membersMap: Map<string, MutableMemberRecord>
    readonly channelsMap: Map<string, InternalChannelState>
  },
  emitter: EventEmitter,
  accessors: {
    readonly getHead: () => number
    readonly setHead: (seq: number) => void
    readonly getTitle: () => string
    readonly getFinished: () => boolean
  },
): BoardMutableState {
  return {
    swarmId: init.swarmId,
    workspaceRoot: init.workspaceRoot,
    boardFile: init.boardFile,
    membersFile: init.membersFile,
    runtimeFile: init.runtimeFile,
    createdAt: init.createdAt,
    emitter,
    messages: init.messages,
    membersMap: init.membersMap,
    channelsMap: init.channelsMap,
    getHead: accessors.getHead,
    setHead: accessors.setHead,
    getTitle: accessors.getTitle,
    getFinished: accessors.getFinished,
  }
}
