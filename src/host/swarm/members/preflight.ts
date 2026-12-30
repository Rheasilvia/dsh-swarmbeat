import type { Board } from '@host/board'
import { errorMessage } from '@host/platform'
import {
  deriveForkSourceState,
  getRoleCapabilities,
  isMemberStarting,
  isValidMemberName,
  resolvePublicRole,
  resolveRequestedAddIdentity,
  type MemberTaskReference,
  type ResolvedAddIdentity,
  type SwarmAddErrorCode,
  type SwarmExecutorModelConfig,
  type SwarmMemberRecord,
  type SwarmWorkspaceMode,
} from '@shared'
import type {
  CapturedForkCursor,
  PreparedForkSnapshot,
  SwarmAgentAdapter,
  SwarmModelSelection,
} from '../adapter.ts'
import { validateBatchAddArgs, type SwarmAddArgs } from '../commands/schemas.ts'
import {
  buildPlannedRequests,
  getForkableSourceWorkspaces,
  resolveMemberWorkspaceMode,
  type PlannedMemberRequest,
} from '../helpers.ts'
import { reviewCapacityError } from '../tasks/review.ts'
import { resolveAddModelSelection } from './models.ts'

export type SwarmAddPreflightErrorCode = Exclude<SwarmAddErrorCode, 'partial_failure'>

export type SwarmAddFailure = {
  readonly ok: false
  readonly code: SwarmAddPreflightErrorCode
  readonly reason: string
}

export interface ValidatedAddPlan {
  readonly references: MemberTaskReference
  readonly requests: readonly PlannedMemberRequest[]
  readonly identities: ReadonlyMap<string, ResolvedAddIdentity>
  readonly homeChannel: string
  readonly effectiveChannels: readonly string[]
  readonly selection: SwarmModelSelection
  readonly forkSource: SwarmMemberRecord | null
  readonly forkSnapshot: PreparedForkSnapshot | null
}

export type AddPreflightPrepared =
  | {
      readonly ok: true
      readonly requests: readonly PlannedMemberRequest[]
      readonly selection: SwarmModelSelection
      readonly forkSnapshot: PreparedForkSnapshot | null
    }
  | SwarmAddFailure

export type BoardPreflightResult =
  | {
      readonly ok: true
      readonly adder: SwarmMemberRecord
      readonly identities: ReadonlyMap<string, ResolvedAddIdentity>
      readonly homeChannel: string
      readonly effectiveChannels: readonly string[]
      readonly forkSource: SwarmMemberRecord | null
    }
  | SwarmAddFailure

export function createAddFailure(
  code: SwarmAddPreflightErrorCode,
  reason: string,
): SwarmAddFailure {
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

const invalidAdd = (reason: string): SwarmAddFailure => createAddFailure('invalid_request', reason)

function resolveTargetChannels(
  board: Board,
  adder: SwarmMemberRecord,
  rawChannels: readonly string[] | undefined,
  channelsEnabled = true,
):
  | {
      readonly ok: true
      readonly homeChannel: string
      readonly effectiveChannels: readonly string[]
    }
  | SwarmAddFailure {
  const requestedChannels = rawChannels?.map((ch) => ch.toLowerCase())
  if (requestedChannels !== undefined) {
    if (!channelsEnabled) return invalidAdd('channels are disabled in swarm configuration')
    for (const ch of requestedChannels) {
      const existing = board.getChannel(ch)
      if (existing === null) return invalidAdd(`channel ${JSON.stringify(ch)} does not exist`)
      if (existing.archived) return invalidAdd(`channel ${JSON.stringify(ch)} is archived`)
    }
  }
  const inheritAdderChannels = !getRoleCapabilities(adder).seesAllChannels
  const homeChannel =
    requestedChannels?.[0] ?? (inheritAdderChannels ? board.homeChannelOf(adder) : 'main')
  const effectiveChannels =
    requestedChannels !== undefined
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
  for (const request of requests) {
    try {
      board.validatePost({
        agent: adderName,
        text: `@${request.name} ${request.brief}`,
        channel: homeChannel,
      })
    } catch (error) {
      return invalidAdd(errorMessage(error))
    }
  }
  return null
}

function resolveForkSource(
  board: Board,
  rawFork: string | undefined,
): { readonly ok: true; readonly forkSource: SwarmMemberRecord | null } | SwarmAddFailure {
  if (rawFork === undefined) return { ok: true, forkSource: null }
  const name = rawFork.trim().replace(/^@\s*/u, '')
  if (name.length === 0) return invalidAdd('cannot fork: an empty member name was given')
  const source = board.member(name)
  if (source === null) {
    return createAddFailure(
      'source_unavailable',
      `cannot fork ${JSON.stringify(name)}: no swarm member with that name`,
    )
  }
  return { ok: true, forkSource: source }
}

export function validateBoardPreflight(
  board: Board,
  maxLiveWorkers: number,
  reservations: ValidatedAddPlan['identities'],
  adderName: string,
  args: SwarmAddArgs,
  requests: readonly PlannedMemberRequest[],
  channelsEnabled = true,
): BoardPreflightResult {
  const latestAdder = board.member(adderName)
  if (latestAdder === null || latestAdder.killed) {
    return invalidAdd(`member ${JSON.stringify(adderName)} cannot add workers`)
  }
  if (args.brief.trim().length === 0) return invalidAdd('brief cannot be empty')
  const identities = new Map<string, ResolvedAddIdentity>()
  for (const request of requests) {
    if (!isValidMemberName(request.name)) {
      return invalidAdd(
        `invalid worker name ${JSON.stringify(request.name)}: use [a-z0-9][a-z0-9_-]{0,23} and avoid all, coordinator and coordinator-*`,
      )
    }
    if (identities.has(request.name)) {
      return invalidAdd(`duplicate planned worker name ${JSON.stringify(request.name)}`)
    }
    if (reservations.has(request.name) || board.member(request.name) !== null) {
      return invalidAdd(
        `the swarm already has a member named ${JSON.stringify(request.name)}; killed names cannot be reused`,
      )
    }
    const resolved = resolveRequestedAddIdentity({
      name: request.name,
      ...(args.role !== undefined ? { requestedRole: args.role } : {}),
      adder: latestAdder,
    })
    if (!resolved.ok) return invalidAdd(resolved.reason)
    if (
      resolved.identity.publicRole === 'monitor' &&
      board.monitorMode &&
      board.monitorMode !== 'active'
    )
      return invalidAdd('Enable active mode before adding a Monitor.')
    identities.set(request.name, resolved.identity)
  }
  const channelResult = resolveTargetChannels(board, latestAdder, args.channels, channelsEnabled)
  if (!channelResult.ok) return channelResult
  const briefFailure = validateBriefPosts(
    board,
    latestAdder.name,
    channelResult.homeChannel,
    requests,
  )
  if (briefFailure !== null) return briefFailure
  const forkResult = resolveForkSource(board, args.fork)
  if (!forkResult.ok) return forkResult
  if (forkResult.forkSource !== null) {
    const sourcePublicRole = resolvePublicRole(forkResult.forkSource)
    for (const identity of identities.values()) {
      const allowedFork =
        identity.publicRole === sourcePublicRole ||
        (sourcePublicRole === 'coordinator' && identity.publicRole === 'worker')
      if (!allowedFork) {
        return createAddFailure(
          'fork_boundary_unsupported',
          `cannot fork ${sourcePublicRole} @${forkResult.forkSource.name} into ${identity.publicRole}; omit fork to start cold`,
        )
      }
    }
  }
  const issue = reviewCapacityError(board, maxLiveWorkers, reservations, identities)
  if (issue) return createAddFailure('quota_exceeded', issue)
  return {
    ok: true,
    adder: latestAdder,
    identities,
    homeChannel: channelResult.homeChannel,
    effectiveChannels: channelResult.effectiveChannels,
    forkSource: forkResult.forkSource,
  }
}

function captureInitialForkCursor(
  adapter: SwarmAgentAdapter,
  source: SwarmMemberRecord,
): { readonly ok: true; readonly value: CapturedForkCursor } | SwarmAddFailure {
  if (adapter.captureForkCursor !== undefined) {
    const captured = adapter.captureForkCursor(source)
    if (!captured.ok) {
      return createAddFailure(captured.code, captured.reason)
    }
    return captured
  }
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

export function checkWorkspaceModesPreflight(
  adapter: SwarmAgentAdapter,
  adderName: string,
  args: SwarmAddArgs,
  defaultWorkspaceMode: SwarmWorkspaceMode,
  identities: ReadonlyMap<string, ResolvedAddIdentity>,
  forkSource: SwarmMemberRecord | null,
): SwarmAddFailure | null {
  if (adapter.checkWorkspacePreflight === undefined) return null
  const cloned =
    forkSource && args.workspace === undefined ? getForkableSourceWorkspaces(forkSource) : []
  const modes = new Set<SwarmWorkspaceMode>(
    cloned.length
      ? cloned.map((ws) => ws.kind)
      : [...identities].map(([name, identity]) =>
          resolveMemberWorkspaceMode(args.workspace, defaultWorkspaceMode, {
            name,
            ...identity,
            public_role: identity.publicRole,
          }),
        ),
  )
  for (const workspaceMode of modes) {
    try {
      adapter.checkWorkspacePreflight({ addedBy: adderName, workspaceMode })
    } catch (error) {
      return createAddFailure(
        error instanceof SwarmAddCodedError && error.code !== 'partial_failure'
          ? error.code
          : 'invalid_request',
        errorMessage(error),
      )
    }
  }
  return null
}

export async function preflightAddWorkers(
  board: Board,
  adapter: SwarmAgentAdapter,
  maxLiveWorkers: number,
  reservations: ValidatedAddPlan['identities'],
  adder: SwarmMemberRecord,
  args: SwarmAddArgs,
  channelsEnabled = true,
  executorConfig?: SwarmExecutorModelConfig,
  defaultWorkspaceMode: SwarmWorkspaceMode = 'inherit',
): Promise<AddPreflightPrepared> {
  const batchError = validateBatchAddArgs(args.n, args.tasks)
  if (batchError !== null) {
    return createAddFailure('invalid_request', batchError)
  }
  const tasks = args.tasks !== undefined && args.tasks.length > 0 ? args.tasks : null
  const n = args.n ?? null
  const baseName = args.name.toLowerCase()
  const requests = buildPlannedRequests(baseName, args.brief, tasks, n)

  const initial = validateBoardPreflight(
    board,
    maxLiveWorkers,
    reservations,
    adder.name,
    args,
    requests,
    channelsEnabled,
  )
  if (!initial.ok) {
    return initial
  }

  const workspaceFailure = checkWorkspaceModesPreflight(
    adapter,
    initial.adder.name,
    args,
    defaultWorkspaceMode,
    initial.identities,
    initial.forkSource,
  )
  if (workspaceFailure !== null) {
    return workspaceFailure
  }

  const caller = adapter.currentModel(board.coordinator() ?? initial.adder)
  const callerSnap = caller && { ...caller }
  const cfgSnap = executorConfig && {
    provider: executorConfig.provider,
    model: executorConfig.model,
    effort: executorConfig.effort,
  }

  let forkCursor: CapturedForkCursor | null = null
  if (initial.forkSource !== null) {
    const captured = captureInitialForkCursor(adapter, initial.forkSource)
    if (!captured.ok) {
      return captured
    }
    forkCursor = captured.value
  }

  let selection: SwarmModelSelection
  try {
    selection = await resolveAddModelSelection(adapter, callerSnap, cfgSnap)
  } catch (error) {
    return createAddFailure('invalid_request', errorMessage(error))
  }

  let forkSnapshot: PreparedForkSnapshot | null = null
  if (forkCursor !== null && adapter.prepareForkSnapshot !== undefined) {
    const prepared = await adapter.prepareForkSnapshot(forkCursor)
    if (!prepared.ok) {
      return createAddFailure(prepared.code, prepared.reason)
    }
    forkSnapshot = prepared.value
  }

  return {
    ok: true,
    requests,
    selection,
    forkSnapshot,
  }
}
