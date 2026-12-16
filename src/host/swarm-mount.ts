import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { buildRestartRecoveryNotice } from '@shared'
import { DshAgentAdapter, type DshAdapterRuntime } from '@host/adapter'
import { SwarmOrchestrator } from '@host/swarm'
import {
  readSwarmPluginConfig,
  resolveSwarmRootDir,
  type SwarmPluginConfigSource,
} from './config.ts'
import { lookupOptionalService } from './dsh-compat.ts'

export interface SwarmEntry {
  readonly rootSessionId: string
  readonly rootAgent: Agent
  readonly orchestrator: SwarmOrchestrator
  readonly adapter: DshAgentAdapter
}

export function isSafeSwarmId(swarmId: string | null | undefined): swarmId is string {
  if (swarmId === undefined || swarmId === null) return false
  const trimmed = swarmId.trim()
  return (
    trimmed.length > 0 &&
    trimmed !== '.' &&
    trimmed !== '..' &&
    !trimmed.includes('/') &&
    !trimmed.includes('\\')
  )
}

function createSwarmRuntimeBridge(orchestrator: SwarmOrchestrator): DshAdapterRuntime {
  return {
    channelsEnabled: orchestrator.channelsEnabled,
    resolveMember: (memberName) => orchestrator.board.member(memberName),
    resolveMemberBySessionId: (sessionId) =>
      orchestrator.board
        .allMembers()
        .find((m) => m.dsh_session_id === sessionId || m.conversation_id === sessionId) ?? null,
    assembleMemberPrompt: (target) => orchestrator.assembleMemberPrompt(target),
    recordLastTurnEnd: (memberName, lastTurnEnd) => {
      orchestrator.recordLastTurnEnd(memberName, lastTurnEnd)
    },
    onTurnStart: (memberName) => {
      orchestrator.onTurnStart(memberName)
    },
    onTurnEnd: (memberName) => {
      orchestrator.onTurnEnd(memberName)
    },
    onAssistantText: (memberName, hasVisibleText) => {
      orchestrator.onAssistantText(memberName, hasVisibleText)
    },
    onPreStep: (memberName, context) => orchestrator.onPreStep(memberName, context),
    onTurnStopping: (memberName, onBlocked) => {
      const guard = orchestrator.checkStop(memberName)
      if (!guard.allow) {
        onBlocked(guard.note, guard.reason)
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

function resolveWorkspaceRoot(ctx: Context, agent: Agent): string {
  const wd = lookupOptionalService(ctx, 'workingDirectory')
  if (wd !== undefined && typeof wd.get === 'function') {
    try {
      return wd.get(agent.session)
    } catch {
      return agent.session.header.cwd ?? process.cwd()
    }
  }
  return agent.session.header.cwd ?? process.cwd()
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
