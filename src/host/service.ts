import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  isSwarmRegisteredCommand,
  SWARM_PRIMARY_COMMAND,
  SWARM_REGISTERED_COMMANDS,
  SWARM_SETTINGS_SUBCOMMAND,
  type SwarmRegisteredCommand,
} from '@shared'
import { DshAgentAdapter, type DshAdapterRuntime } from '@host/adapter'
import { Board } from '@host/board'
import { SwarmOrchestrator } from '@host/swarm'
import {
  readSwarmPluginConfig,
  resolveSwarmRootDir,
  type SwarmPluginConfig,
  type SwarmPluginConfigSource,
} from './config.ts'
import { lookupOptionalService } from './dsh-compat.ts'
import { registerSwarmHttpRoutes, type SwarmLookupProvider } from './http-api.ts'
import { registerSwarmProjection } from './projection.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    agySwarm: AgySwarmService
  }
}

interface SwarmEntry {
  readonly rootSessionId: string
  readonly orchestrator: SwarmOrchestrator
  readonly adapter: DshAgentAdapter
}

function createSwarmRuntimeBridge(orchestrator: SwarmOrchestrator): DshAdapterRuntime {
  return {
    channelsEnabled: orchestrator.channelsEnabled,
    resolveMember: (memberName) => orchestrator.board.member(memberName),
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

export class AgySwarmService extends Service implements SwarmLookupProvider {
  private readonly pluginConfigSource: SwarmPluginConfigSource
  private readonly swarms = new Map<string, SwarmEntry>()
  private readonly activations = new Map<string, Promise<SwarmEntry>>()
  private readonly sessionToSwarm = new Map<string, string>()
  private readonly waitingReaders = new Map<string, Set<(live: Board) => void>>()
  private readonly knownChildSessions = new Set<string>()
  private readonly teardowns: Array<() => void> = []

  constructor(ctx: Context, config: SwarmPluginConfigSource) {
    super(ctx, 'agySwarm')
    this.pluginConfigSource = config
  }

  private readPluginConfig(): SwarmPluginConfig {
    return readSwarmPluginConfig(this.pluginConfigSource)
  }

  protected [Service.init](): void {
    this.teardowns.push(registerSwarmProjection(this.ctx))
    this.teardowns.push(registerSwarmHttpRoutes(this.ctx, this))
    this.ctx.effect(() => () => {
      this.cleanupAll()
    })
  }

  getSwarm(swarmId?: string | null): SwarmOrchestrator | null {
    if (swarmId !== undefined && swarmId !== null && swarmId.length > 0) {
      return this.swarms.get(swarmId)?.orchestrator ?? null
    }
    if (this.swarms.size === 1) {
      const only = this.swarms.values().next().value
      return only !== undefined ? only.orchestrator : null
    }
    return null
  }

  getBoard(swarmId?: string | null): Board | null {
    const active = this.getSwarm(swarmId)
    if (active !== null) return active.board
    if (swarmId === undefined || swarmId === null) return null
    const trimmed = swarmId.trim()
    if (
      trimmed.length === 0 ||
      trimmed === '.' ||
      trimmed === '..' ||
      trimmed.includes('/') ||
      trimmed.includes('\\')
    ) {
      return null
    }
    const dir = resolveSwarmRootDir(this.pluginConfigSource, trimmed)
    if (!existsSync(join(dir, 'members.json')) && !existsSync(join(dir, 'board.jsonl'))) {
      return null
    }
    return new Board({ dir, swarmId: trimmed, readOnly: true })
  }

  onBoardActivation(swarmId: string, listener: (live: Board) => void): () => void {
    const readers = this.waitingReaders.get(swarmId) ?? new Set<(live: Board) => void>()
    readers.add(listener)
    this.waitingReaders.set(swarmId, readers)
    return () => {
      readers.delete(listener)
      if (readers.size === 0) this.waitingReaders.delete(swarmId)
    }
  }

  orchestratorForSession(sessionId: string): SwarmOrchestrator | null {
    const swarmId = this.sessionToSwarm.get(sessionId)
    if (swarmId === undefined) return null
    return this.swarms.get(swarmId)?.orchestrator ?? null
  }

  assertRootSessionForSettings(agent: Agent): void {
    if (!this.isRootSession(agent)) {
      throw new Error(
        `/${SWARM_PRIMARY_COMMAND} ${SWARM_SETTINGS_SUBCOMMAND} can only be opened from a root session.`,
      )
    }
  }

  async activateForAgent(
    rootAgent: Agent,
    rawGoal = '',
    commandName: SwarmRegisteredCommand = SWARM_PRIMARY_COMMAND,
  ): Promise<{ readonly swarmId: string; readonly orchestrator: SwarmOrchestrator }> {
    if (!this.readPluginConfig().enabled) {
      throw new Error('SwarmBeat plugin is disabled in configuration')
    }
    if (!isSwarmRegisteredCommand(commandName)) {
      const candidate: unknown = commandName
      throw new Error(
        `Unsupported SwarmBeat command "${String(candidate)}". Expected one of: ${SWARM_REGISTERED_COMMANDS.map((name) => `/${name}`).join(', ')}.`,
      )
    }
    if (!this.isRootSession(rootAgent)) {
      throw new Error(`/${SWARM_PRIMARY_COMMAND} can only be activated from a root session.`)
    }

    const sessionId = rootAgent.id
    let activation = this.activations.get(sessionId)
    if (!activation) {
      activation = this.activateRoot(rootAgent)
      this.activations.set(sessionId, activation)
    }
    try {
      const { orchestrator } = await activation
      this.enqueueCoordinatorGoal(rootAgent, rawGoal, commandName)
      return { swarmId: orchestrator.swarmId, orchestrator }
    } finally {
      if (this.activations.get(sessionId) === activation) this.activations.delete(sessionId)
    }
  }

  private async activateRoot(rootAgent: Agent): Promise<SwarmEntry> {
    const existingSwarmId = this.sessionToSwarm.get(rootAgent.id)
    if (existingSwarmId !== undefined) {
      const existing = this.swarms.get(existingSwarmId)
      if (existing !== undefined) {
        if (existing.orchestrator.board.finished) {
          const currentSelection = rootAgent.model.current()
          await existing.orchestrator.reopen(
            currentSelection?.model !== undefined ? { model: currentSelection.model } : {},
          )
        }
        return existing
      }
    }

    const currentConfig = this.readPluginConfig()
    const rootDir = resolveSwarmRootDir(currentConfig, rootAgent.id)
    const workspaceRoot = this.resolveWorkspaceRoot(rootAgent)
    const swarmId = rootAgent.id
    const adapter = new DshAgentAdapter(this.ctx, rootAgent, {
      channels: currentConfig.channels,
      onChildRegistered: (childId) => {
        this.knownChildSessions.add(childId)
      },
      onChildUnregistered: (childId) => {
        this.knownChildSessions.delete(childId)
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: rootDir,
      swarmId,
      workspaceRoot,
      defaultWorkspaceMode: currentConfig.defaultWorkspaceMode,
      maxLiveWorkers: currentConfig.maxLiveWorkers,
      getDefaultWorkspaceMode: () => this.readPluginConfig().defaultWorkspaceMode,
      getMaxLiveWorkers: () => this.readPluginConfig().maxLiveWorkers,
      channels: currentConfig.channels,
      variant: currentConfig.variant,
      coordinatorCoalesceMs: 1_200,
      openBoardCommand: '',
      adapter,
    })
    try {
      adapter.bindRuntime(createSwarmRuntimeBridge(orchestrator))

      const currentSelection = rootAgent.model.current()
      if (orchestrator.board.finished) {
        await orchestrator.reopen(
          currentSelection?.model !== undefined ? { model: currentSelection.model } : {},
        )
      } else {
        orchestrator.ensureCoordinator({
          model: currentSelection?.model ?? 'default',
          conversationId: rootAgent.id,
          dshSessionId: rootAgent.id,
        })
      }
    } catch (error) {
      adapter.dispose()
      orchestrator.close()
      throw error
    }

    const entry = { rootSessionId: rootAgent.id, orchestrator, adapter }
    this.swarms.set(swarmId, entry)
    this.sessionToSwarm.set(rootAgent.id, swarmId)
    const readers = this.waitingReaders.get(swarmId)
    this.waitingReaders.delete(swarmId)
    for (const listener of readers ?? []) listener(orchestrator.board)

    return entry
  }

  private isRootSession(agent: Agent): boolean {
    if (this.knownChildSessions.has(agent.id)) return false
    const header = agent.session.header as {
      readonly origin?: string
      readonly parentSession?: string
    }
    if (header.origin !== undefined || header.parentSession !== undefined) {
      return false
    }
    return true
  }

  private enqueueCoordinatorGoal(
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

  private resolveWorkspaceRoot(agent: Agent): string {
    const wd = lookupOptionalService(this.ctx, 'workingDirectory')
    if (wd !== undefined && typeof wd.get === 'function') {
      try {
        return wd.get(agent.session)
      } catch {
        return agent.session.header.cwd ?? process.cwd()
      }
    }
    return agent.session.header.cwd ?? process.cwd()
  }

  private cleanupAll(): void {
    for (const dispose of this.teardowns.splice(0)) {
      try {
        dispose()
      } catch {
        continue
      }
    }
    for (const entry of this.swarms.values()) {
      entry.adapter.dispose()
      entry.orchestrator.close()
    }
    this.waitingReaders.clear()
    this.swarms.clear()
    this.sessionToSwarm.clear()
    this.knownChildSessions.clear()
  }
}
