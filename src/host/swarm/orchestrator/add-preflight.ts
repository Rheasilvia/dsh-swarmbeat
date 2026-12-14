import type { Board } from '@host/board'
import {
  deriveForkSourceState,
  getRoleCapabilities,
  isMemberStarting,
  isValidMemberName,
  type SwarmAddErrorCode,
  type SwarmMemberRecord,
} from '@shared'
import type { CapturedForkCursor, PreparedForkSnapshot, SwarmAgentAdapter } from '../adapter.ts'
import type { SwarmAddArgs } from './command-schemas.ts'
import {
  buildPlannedRequests,
  resolveRequestedModel,
  type PlannedMemberRequest,
} from './helpers.ts'

export type SwarmAddFailure = {
  readonly ok: false
  readonly code: SwarmAddErrorCode
  readonly reason: string
}

export interface ValidatedAddPlan {
  readonly requests: readonly PlannedMemberRequest[]
  readonly homeChannel: string
  readonly effectiveChannels: readonly string[]
  readonly model: string
  readonly forkSource: SwarmMemberRecord | null
  readonly forkSnapshot: PreparedForkSnapshot | null
}

export type AddPreflightResult =
  { readonly ok: true; readonly plan: ValidatedAddPlan } | SwarmAddFailure

export interface AddPreflightDeps {
  readonly board: Board
  readonly adapter: SwarmAgentAdapter
  readonly maxLiveWorkers: number
  readonly reservedWorkerNames: Set<string>
}

interface BoardPreflightSnapshot {
  readonly ok: true
  readonly adder: SwarmMemberRecord
  readonly homeChannel: string
  readonly effectiveChannels: readonly string[]
  readonly forkSource: SwarmMemberRecord | null
}

export function createAddFailure(code: SwarmAddErrorCode, reason: string): SwarmAddFailure {
  return { ok: false, code, reason }
}

export class SwarmAddCodedError extends Error {
  readonly code: SwarmAddErrorCode

  constructor(code: SwarmAddErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SwarmAddCodedError'
    this.code = code
  }
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function validatePlannedNames(
  board: Board,
  reservedWorkerNames: ReadonlySet<string>,
  requests: readonly PlannedMemberRequest[],
): SwarmAddFailure | null {
  const seenPlannedNames = new Set<string>()
  for (const request of requests) {
    if (request.name.includes('--') || !isValidMemberName(request.name)) {
      return createAddFailure(
        'invalid_request',
        `invalid worker name ${JSON.stringify(request.name)}: use lowercase letters, digits, - or _, starting with a letter or digit, at most 24 characters; "all", "coordinator", and "coordinator-*" are reserved`,
      )
    }
    if (seenPlannedNames.has(request.name)) {
      return createAddFailure(
        'invalid_request',
        `duplicate planned worker name ${JSON.stringify(request.name)}`,
      )
    }
    seenPlannedNames.add(request.name)
    if (reservedWorkerNames.has(request.name) || board.member(request.name) !== null) {
      return createAddFailure(
        'invalid_request',
        `the swarm already has a member named ${JSON.stringify(request.name)}; killed names cannot be reused`,
      )
    }
  }
  return null
}

function resolveTargetChannels(
  board: Board,
  adder: SwarmMemberRecord,
  rawChannels: readonly string[] | undefined,
):
  | {
      readonly ok: true
      readonly homeChannel: string
      readonly effectiveChannels: readonly string[]
    }
  | SwarmAddFailure {
  const requestedChannels =
    rawChannels !== undefined ? rawChannels.map((ch) => ch.toLowerCase()) : null
  if (requestedChannels !== null) {
    for (const ch of requestedChannels) {
      const existing = board.getChannel(ch)
      if (existing === null) {
        return createAddFailure('invalid_request', `channel ${JSON.stringify(ch)} does not exist`)
      }
      if (existing.archived) {
        return createAddFailure('invalid_request', `channel ${JSON.stringify(ch)} is archived`)
      }
    }
  }
  const inheritAdderChannels = !getRoleCapabilities(adder).seesAllChannels
  const homeChannel =
    requestedChannels !== null && requestedChannels[0] !== undefined
      ? requestedChannels[0]
      : inheritAdderChannels
        ? board.homeChannelOf(adder)
        : 'main'
  const effectiveChannels =
    requestedChannels !== null
      ? [...new Set(requestedChannels.filter((ch) => ch !== 'main'))]
      : inheritAdderChannels
        ? [...adder.channels]
        : []
  return { ok: true, homeChannel, effectiveChannels }
}

function validateBriefPosts(
  board: Board,
  adderName: string,
  homeChannel: string,
  requests: readonly PlannedMemberRequest[],
): SwarmAddFailure | null {
  const cumulativeRoster: string[] = []
  for (const request of requests) {
    cumulativeRoster.push(request.name)
    try {
      board.validatePost({
        agent: adderName,
        text: `@${request.name} ${request.brief}`,
        channel: homeChannel,
        additionalRosterNames: cumulativeRoster,
      })
    } catch (error) {
      return createAddFailure('invalid_request', errorMessageOf(error))
    }
  }
  return null
}

function resolveForkSource(
  board: Board,
  rawFork: string | undefined,
): { readonly ok: true; readonly forkSource: SwarmMemberRecord | null } | SwarmAddFailure {
  if (rawFork === undefined) {
    return { ok: true, forkSource: null }
  }
  let name = rawFork.trim()
  if (name.startsWith('@')) {
    name = name.slice(1).trim()
  }
  if (name.length === 0) {
    return createAddFailure('invalid_request', 'cannot fork: an empty member name was given')
  }
  const source = board.member(name)
  if (source === null) {
    return createAddFailure(
      'source_unavailable',
      `cannot fork ${JSON.stringify(name)}: no swarm member with that name`,
    )
  }
  return { ok: true, forkSource: source }
}

function validateBoardPreflight(
  { board, maxLiveWorkers, reservedWorkerNames }: AddPreflightDeps,
  adderName: string,
  args: SwarmAddArgs,
  requests: readonly PlannedMemberRequest[],
): BoardPreflightSnapshot | SwarmAddFailure {
  const latestAdder = board.member(adderName)
  if (latestAdder === null || latestAdder.killed) {
    return createAddFailure(
      'invalid_request',
      `member ${JSON.stringify(adderName)} cannot add workers`,
    )
  }
  if (args.brief.trim().length === 0) {
    return createAddFailure('invalid_request', 'brief cannot be empty')
  }
  const nameFailure = validatePlannedNames(board, reservedWorkerNames, requests)
  if (nameFailure !== null) {
    return nameFailure
  }
  const channelResult = resolveTargetChannels(board, latestAdder, args.channels)
  if (!channelResult.ok) {
    return channelResult
  }
  const briefFailure = validateBriefPosts(
    board,
    latestAdder.name,
    channelResult.homeChannel,
    requests,
  )
  if (briefFailure !== null) {
    return briefFailure
  }
  const forkResult = resolveForkSource(board, args.fork)
  if (!forkResult.ok) {
    return forkResult
  }
  const reservedCount = [...reservedWorkerNames].filter(
    (name) => board.member(name) === null,
  ).length
  const liveWorkerCount = board.liveWorkerCount() + reservedCount
  if (maxLiveWorkers > 0 && liveWorkerCount + requests.length > maxLiveWorkers) {
    return createAddFailure(
      'quota_exceeded',
      `cannot add ${String(requests.length)} worker(s): swarm already has ${String(liveWorkerCount)} live or reserved worker(s) (limit ${String(maxLiveWorkers)}); kill a finished worker to free a slot`,
    )
  }
  return {
    ok: true,
    adder: latestAdder,
    homeChannel: channelResult.homeChannel,
    effectiveChannels: channelResult.effectiveChannels,
    forkSource: forkResult.forkSource,
  }
}

function captureInitialForkCursor(
  adapter: SwarmAgentAdapter,
  source: SwarmMemberRecord,
): { readonly ok: true; readonly value: CapturedForkCursor } | SwarmAddFailure {
  if (isMemberStarting(source)) {
    return createAddFailure(
      'source_unavailable',
      `cannot fork ${JSON.stringify(source.name)}: member is still starting and has no initialized session yet`,
    )
  }
  const sourceSessionId = source.dsh_session_id ?? source.conversation_id
  if (sourceSessionId === null || sourceSessionId.length === 0) {
    return createAddFailure(
      'source_unavailable',
      `cannot fork ${JSON.stringify(source.name)}: member has no initialized session yet`,
    )
  }
  if (adapter.captureForkCursor !== undefined) {
    const captured = adapter.captureForkCursor(source)
    if (!captured.ok) {
      return createAddFailure(captured.code, captured.reason)
    }
    return captured
  }
  return {
    ok: true,
    value: {
      sourceName: source.name,
      sourceSessionId,
      exclusiveOffset: null,
      sourceState: deriveForkSourceState(source),
    },
  }
}

export async function preflightAddWorkers(
  deps: AddPreflightDeps,
  adder: SwarmMemberRecord,
  args: SwarmAddArgs,
): Promise<AddPreflightResult> {
  const tasks = args.tasks !== undefined && args.tasks.length > 0 ? args.tasks : null
  const n = args.n ?? null
  const baseName = args.name.toLowerCase()
  const requests = buildPlannedRequests(baseName, args.brief, tasks, n)

  const initial = validateBoardPreflight(deps, adder.name, args, requests)
  if (!initial.ok) {
    return initial
  }

  let forkCursor: CapturedForkCursor | null = null
  if (initial.forkSource !== null) {
    const captured = captureInitialForkCursor(deps.adapter, initial.forkSource)
    if (!captured.ok) {
      return captured
    }
    forkCursor = captured.value
  }

  const availableModels = await deps.adapter.listModels()
  let model: string
  try {
    model = resolveRequestedModel(args.model, initial.adder.model, availableModels)
  } catch (error) {
    return createAddFailure('invalid_request', errorMessageOf(error))
  }

  let forkSnapshot: PreparedForkSnapshot | null = null
  if (forkCursor !== null && deps.adapter.prepareForkSnapshot !== undefined) {
    const prepared = await deps.adapter.prepareForkSnapshot(forkCursor)
    if (!prepared.ok) {
      return createAddFailure(prepared.code, prepared.reason)
    }
    forkSnapshot = prepared.value
  }

  const confirmed = validateBoardPreflight(deps, adder.name, args, requests)
  if (!confirmed.ok) {
    return confirmed
  }

  for (const request of requests) {
    deps.reservedWorkerNames.add(request.name)
  }
  return {
    ok: true,
    plan: {
      requests,
      homeChannel: confirmed.homeChannel,
      effectiveChannels: confirmed.effectiveChannels,
      model,
      forkSource: confirmed.forkSource,
      forkSnapshot,
    },
  }
}
