import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  buildRestartRecoveryNotice,
  isMemberWakeBlocked,
  type SwarmRegisteredCommand,
} from '@shared'
import {
  createBlockedSwarmMemberResumeError,
  DshAgentAdapter,
  type DshAdapterRuntime,
} from '@host/adapter'
import { inspectPersistedSwarmMemberBySession } from '@host/board'
import { SwarmOrchestrator } from '@host/swarm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import {
  isSafeSwarmId,
  readSwarmPluginConfig,
  resolveSwarmRootDir,
  type SwarmPluginConfigSource,
} from './config.ts'
import { lookupOptionalService, readAgentWorkingDirectory } from './dsh-compat.ts'

export { isSafeSwarmId }

export interface SwarmEntry {
  readonly rootSessionId: string
  readonly rootAgent: Agent
  readonly orchestrator: SwarmOrchestrator
  readonly adapter: DshAgentAdapter
}

function readParentSessionFromHeader(header: unknown): string | null {
  if (typeof header !== 'object' || header === null) return null
  const parentSession = 'parentSession' in header ? header.parentSession : undefined
  return typeof parentSession === 'string' && parentSession.length > 0 ? parentSession : null
}

function readAgentParentSession(agent: Agent): string | null {
  try {
    return readParentSessionFromHeader(agent.session.header)
  } catch {
    return null
  }
}

function readLiveOrSessionParent(
  ctx: Context,
  sessionId: string,
): { readonly found: true; readonly parentId: string | null } | { readonly found: false } {
  const agents = lookupOptionalService(ctx, 'agents')
  const live = agents?.get(sessionId as SessionId)
  if (live !== undefined) return { found: true, parentId: readAgentParentSession(live) }
  const sessions = lookupOptionalService(ctx, 'sessions')
  try {
    const stored = sessions?.get?.(sessionId as SessionId)
    if (stored !== undefined) {
      return { found: true, parentId: readParentSessionFromHeader(stored.header) }
    }
  } catch {
    return { found: false }
  }
  return { found: false }
}

async function readPersistedParentSession(ctx: Context, sessionId: string): Promise<string | null> {
  const persistence = lookupOptionalService(ctx, 'sessionPersistence')
  if (typeof persistence?.open !== 'function') return null
  let handle: Awaited<ReturnType<NonNullable<typeof persistence.open>>> | undefined
  try {
    handle = await persistence.open(sessionId, 'read')
    return readParentSessionFromHeader(handle.header)
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

export function resolveChildRootSessionId(
  ctx: Context,
  agent: Agent,
): string | null | Promise<string | null> {
  const subagents = lookupOptionalService(ctx, 'subagents')
  if (subagents !== undefined && typeof subagents.rootOf === 'function') {
    try {
      const root = subagents.rootOf(agent)
      if (typeof root?.id === 'string' && root.id.length > 0 && root.id !== agent.id) {
        return root.id
      }
    } catch {
      return walkParentSessionRoot(ctx, agent)
    }
  }
  return walkParentSessionRoot(ctx, agent)
}

function walkParentSessionRoot(ctx: Context, agent: Agent): string | null | Promise<string | null> {
  const visited = new Set<string>([agent.id])
  let parentId = readAgentParentSession(agent)
  let topParent: string | null = null
  for (let hop = 0; hop < 16 && parentId !== null; hop += 1) {
    if (visited.has(parentId)) break
    visited.add(parentId)
    topParent = parentId
    const syncLookup = readLiveOrSessionParent(ctx, parentId)
    if (!syncLookup.found) {
      return continueWalkParentSessionRootAsync(ctx, parentId, topParent, visited, hop)
    }
    parentId = syncLookup.parentId
  }
  return topParent
}

async function continueWalkParentSessionRootAsync(
  ctx: Context,
  initialParentId: string,
  initialTopParent: string | null,
  visited: Set<string>,
  initialHop: number,
): Promise<string | null> {
  let parentId: string | null = await readPersistedParentSession(ctx, initialParentId)
  let topParent = initialTopParent
  for (let hop = initialHop + 1; hop < 16 && parentId !== null; hop += 1) {
    if (visited.has(parentId)) break
    visited.add(parentId)
    topParent = parentId
    const syncLookup = readLiveOrSessionParent(ctx, parentId)
    parentId = syncLookup.found
      ? syncLookup.parentId
      : await readPersistedParentSession(ctx, parentId)
  }
  return topParent
}

interface UnmountedMemberResumeDeps {
  readonly ctx: Context
  readonly pluginConfig: SwarmPluginConfigSource
  readonly agent: Agent
  readonly isSwarmMounted: (rootId: string) => boolean
}

function checkPersistedMemberResume(
  deps: UnmountedMemberResumeDeps,
  rootSessionId: string | null,
): void {
  if (
    rootSessionId === null ||
    !isSafeSwarmId(rootSessionId) ||
    deps.isSwarmMounted(rootSessionId)
  ) {
    return
  }
  const found = inspectPersistedSwarmMemberBySession(
    resolveSwarmRootDir(deps.pluginConfig, rootSessionId),
    deps.agent.id,
  )
  if (found === null) return
  if (found.killed) {
    throw createBlockedSwarmMemberResumeError(found.name, 'killed')
  }
  if (found.retired) {
    throw createBlockedSwarmMemberResumeError(found.name, 'retired')
  }
  if (found.finished) {
    throw createBlockedSwarmMemberResumeError(found.name, 'finished')
  }
}

export function assertUnmountedMemberResumeAllowed(
  deps: UnmountedMemberResumeDeps,
): void | Promise<void> {
  const resolved = resolveChildRootSessionId(deps.ctx, deps.agent)
  if (resolved !== null && typeof resolved === 'object') {
    return resolved.then((rootId) => {
      checkPersistedMemberResume(deps, rootId)
    })
  }
  checkPersistedMemberResume(deps, resolved)
  return undefined
}

function createSwarmRuntimeBridge(orchestrator: SwarmOrchestrator): DshAdapterRuntime {
  return {
    channelsEnabled: orchestrator.channelsEnabled,
    isFinished: () => orchestrator.board.finished,
    resolveMember: (memberName) => orchestrator.board.member(memberName),
    resolveMemberBySessionId: (sessionId) =>
      orchestrator.board
        .allMembers()
        .find((m) => m.dsh_session_id === sessionId || m.conversation_id === sessionId) ?? null,
    assembleMemberPrompt: (target) => orchestrator.assembleMemberPrompt(target),
    recordLastTurnEnd: (memberName, lastTurnEnd) => {
      orchestrator.recordLastTurnEnd(memberName, lastTurnEnd)
    },
    onConfinementResolved: (memberName, state) => {
      if (orchestrator.board.member(memberName) !== null) {
        orchestrator.board.updateMemberMetadata(memberName, { confinement: state })
      }
    },
    onTurnStart: (memberName) => {
      orchestrator.onTurnStart(memberName)
    },
    onTurnEnd: (name, turn, aborted) => {
      orchestrator.onTurnEnd(name, turn, aborted)
    },
    onHandoff: (name, kind, id, detail) => orchestrator.wake.handleHandoff(name, kind, id, detail),
    onAssistantText: (memberName, hasVisibleText) => {
      orchestrator.onAssistantText(memberName, hasVisibleText)
    },
    onUserInput: (id, text) => orchestrator.acceptUserInput(id, text),
    onMentionsAdmitted: (name, seqs, inTurn, deliveryId) =>
      orchestrator.recordAdmittedMentions(name, seqs, inTurn, deliveryId),
    onPreStep: (memberName, context) => orchestrator.onPreStep(memberName, context),
    onTurnStopping: (memberName, onBlocked) => {
      const guard = orchestrator.checkStop(memberName)
      if (!guard.allow) {
        const post = guard.unread[0]
        const { board } = orchestrator
        const epoch = board.roundEpoch
        const member = board.member(memberName)
        onBlocked(
          guard.note,
          guard.reason,
          post && {
            seq: post.seq,
            text: `[board] Full post #${String(post.seq)} from @${post.agent} in #${post.channel}. Apply relevant updates before waiting.\n${post.text}`,
            confirm: () => {
              if (
                board.isClosed ||
                board.roundEpoch !== epoch ||
                !member ||
                member !== board.member(memberName) ||
                member.paused ||
                member.phase === 'failed' ||
                isMemberWakeBlocked(member, board.finished)
              )
                return
              board.read(memberName, { seqs: [post.seq], acknowledgeMentions: 'park_guard' })
            },
          },
        )
        return Promise.resolve()
      }
      return orchestrator.settleAfterTurn(memberName).then(() => undefined)
    },
    onTurnError: (memberName, error) => orchestrator.handleTurnError(memberName, error),
    onTurnAborted: (memberName) => {
      orchestrator.handleTurnAborted(memberName)
    },
    executeTool: (memberName, toolName, rawArgs) =>
      orchestrator.executeTool(memberName, toolName, rawArgs),
  }
}

export function findLiveAgentWorkspaceRoot(ctx: Context, swarmId: string): string | undefined {
  const agents = lookupOptionalService(ctx, 'agents')
  const agent =
    agents !== undefined && typeof agents.list === 'function'
      ? agents.list().find((candidate) => candidate.id === swarmId)
      : undefined
  if (agent === undefined) return undefined
  return readAgentWorkingDirectory(ctx, agent, { fallbackToHeaderCwd: true })
}

export function isRootAgentSession(knownChildSessions: ReadonlySet<string>, agent: Agent): boolean {
  if (knownChildSessions.has(agent.id)) return false
  const header = agent.session.header as {
    readonly origin?: string
    readonly parentSession?: string
  }
  return header.origin === undefined && header.parentSession === undefined
}

export function enqueueCoordinatorGoal(
  rootAgent: Agent,
  rawGoal: string,
  commandName: SwarmRegisteredCommand,
): void {
  const trimmed = rawGoal.trim()
  if (trimmed.length === 0) return
  rootAgent.followup(
    createUserMessage({
      content: [{ type: 'text', text: `/${commandName} ${trimmed}` }],
      source: { kind: 'user' },
    }),
  )
}

function resolveWorkspaceRoot(ctx: Context, agent: Agent): string {
  return readAgentWorkingDirectory(ctx, agent, { fallbackToHeaderCwd: true }) ?? process.cwd()
}

export async function mountSwarmEntry(deps: {
  readonly ctx: Context
  readonly pluginConfig: SwarmPluginConfigSource
  readonly rootAgent: Agent
  readonly autoRehydrate: boolean
  readonly isInactiveRoot: () => boolean
  readonly onChildRegistered: (childId: string) => void
  readonly onChildUnregistered: (childId: string) => void
}): Promise<SwarmEntry | null> {
  const currentConfig = readSwarmPluginConfig(deps.pluginConfig)
  const rootDir = resolveSwarmRootDir(currentConfig, deps.rootAgent.id)
  const workspaceRoot = resolveWorkspaceRoot(deps.ctx, deps.rootAgent)
  const swarmId = deps.rootAgent.id
  const adapter = new DshAgentAdapter(deps.ctx, deps.rootAgent, {
    channels: currentConfig.channels,
    onChildRegistered: deps.onChildRegistered,
    onChildUnregistered: deps.onChildUnregistered,
  })
  const orchestrator = new SwarmOrchestrator({
    dir: rootDir,
    swarmId,
    workspaceRoot,
    defaultWorkspaceMode: currentConfig.defaultWorkspaceMode,
    maxLiveWorkers: currentConfig.maxLiveWorkers,
    getDefaultWorkspaceMode: () => readSwarmPluginConfig(deps.pluginConfig).defaultWorkspaceMode,
    getMaxLiveWorkers: () => readSwarmPluginConfig(deps.pluginConfig).maxLiveWorkers,
    getExecutorModelConfig: () => {
      const cfg = readSwarmPluginConfig(deps.pluginConfig)
      return {
        provider: cfg.executorProvider,
        model: cfg.executorModel,
        effort: cfg.executorEffort,
      }
    },
    channels: currentConfig.channels,
    variant: currentConfig.variant,
    coordinatorCoalesceMs: 1_200,
    openBoardCommand: '',
    adapter,
    liveMemberStates: adapter.snapshotLiveMemberStates(),
  })
  const hasExistingCoordinator = orchestrator.board.member('coordinator') !== null
  try {
    adapter.bindRuntime(createSwarmRuntimeBridge(orchestrator), {
      awaitInitialCoordinatorTurnStart: !hasExistingCoordinator,
    })

    const currentSelection = deps.rootAgent.model.current()
    if (orchestrator.board.finished) {
      if (deps.autoRehydrate) {
        adapter.dispose()
        orchestrator.close()
        return null
      }
      await orchestrator.reopen(
        currentSelection?.model !== undefined ? { model: currentSelection.model } : {},
      )
    } else {
      const coordinator = orchestrator.ensureCoordinator({
        model: currentSelection?.model ?? 'default',
        conversationId: deps.rootAgent.id,
        dshSessionId: deps.rootAgent.id,
        isRunning: hasExistingCoordinator && deps.rootAgent.status === 'running',
      })
      const recovery = orchestrator.board.mountRecovery
      if (recovery.recovered) {
        orchestrator.queueRecoveryNotice(
          'coordinator',
          buildRestartRecoveryNotice({
            head: orchestrator.board.head,
            lastReadSeq: coordinator.last_read_seq,
            interrupted: recovery.interrupted,
            waiting: recovery.waiting,
            paused: recovery.paused,
            manual: recovery.manual,
            live: recovery.live,
            hasStoppedWorkers: recovery.hasStoppedWorkers,
            boardToolsUnlocked: coordinator.boardToolsUnlocked,
          }),
        )
      }
      await adapter.reattachLiveMembers(orchestrator.board.allMembers())
    }
    if (deps.isInactiveRoot()) {
      adapter.dispose()
      orchestrator.close()
      return null
    }
  } catch (error) {
    adapter.dispose()
    orchestrator.close()
    throw error
  }
  return { rootSessionId: deps.rootAgent.id, rootAgent: deps.rootAgent, orchestrator, adapter }
}
