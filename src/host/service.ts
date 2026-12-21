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
import { readPersistedSwarmStatus, type Board } from '@host/board'
import type { SwarmOrchestrator } from '@host/swarm'
import { ColdBoardCache } from './cold-board-cache.ts'
import {
  readSwarmPluginConfig,
  resolveSwarmRootDir,
  type SwarmPluginConfig,
  type SwarmPluginConfigSource,
} from './config.ts'
import { lookupOptionalService, readAgentWorkingDirectory } from './dsh-compat.ts'
import { registerSwarmHttpRoutes, type SwarmLookupProvider } from './http-api.ts'
import { registerSwarmProjection } from './projection.ts'
import {
  assertUnmountedMemberResumeAllowed,
  isSafeSwarmId,
  mountSwarmEntry,
  type SwarmEntry,
} from './swarm-mount.ts'

function findLiveAgentWorkspaceRoot(ctx: Context, swarmId: string): string | undefined {
  const agents = lookupOptionalService(ctx, 'agents')
  const agent =
    agents !== undefined && typeof agents.list === 'function'
      ? agents.list().find((candidate) => candidate.id === swarmId)
      : undefined
  if (agent === undefined) return undefined
  return readAgentWorkingDirectory(ctx, agent, { fallbackToHeaderCwd: true })
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    agySwarm: AgySwarmService
  }
}

export class AgySwarmService extends Service implements SwarmLookupProvider {
  private readonly pluginConfigSource: SwarmPluginConfigSource
  private readonly swarms = new Map<string, SwarmEntry>()
  private readonly activations = new Map<string, Promise<SwarmEntry | null>>()
  private readonly sessionToSwarm = new Map<string, string>()
  private readonly waitingReaders = new Map<string, Set<(live: Board) => void>>()
  private readonly knownChildSessions = new Set<string>()
  private readonly disposedAgents = new WeakSet<Agent>()
  private readonly coldBoardCache = new ColdBoardCache()
  private readonly teardowns: Array<() => void> = []
  private disposed = false

  constructor(ctx: Context, config: SwarmPluginConfigSource) {
    super(ctx, 'agySwarm')
    this.pluginConfigSource = config
  }

  private readPluginConfig(): SwarmPluginConfig {
    return readSwarmPluginConfig(this.pluginConfigSource)
  }

  protected [Service.init](): void {
    this.teardowns.push(registerSwarmProjection(this.ctx), registerSwarmHttpRoutes(this.ctx, this))
    this.teardowns.push(
      this.ctx.on('agent/created', async ({ agent, source }) => {
        let isRoot: boolean
        try {
          isRoot = this.isRootSession(agent)
        } catch (error) {
          this.warnAutoRehydrate(agent.id, error)
          return
        }
        if (!isRoot) {
          if (!this.disposed && this.readPluginConfig().enabled) {
            const pendingGuard = assertUnmountedMemberResumeAllowed({
              ctx: this.ctx,
              pluginConfig: this.pluginConfigSource,
              agent,
              isSwarmMounted: (rootId) => this.swarms.has(rootId),
            })
            if (pendingGuard !== undefined) await pendingGuard
          }
          return
        }
        if (source === 'resume') await this.rehydrateRootIfUnfinished(agent)
      }),
    )
    this.teardowns.push(
      this.ctx.on('agent/disposed', ({ agent }) => {
        this.disposedAgents.add(agent)
        this.disposeSwarmForRoot(agent.id, agent)
      }),
    )
    this.rehydrateLiveRoots()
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
    if (!isSafeSwarmId(swarmId)) {
      return null
    }
    const trimmed = swarmId.trim()
    const dir = resolveSwarmRootDir(this.pluginConfigSource, trimmed)
    if (!existsSync(join(dir, 'members.json')) && !existsSync(join(dir, 'board.jsonl'))) {
      this.coldBoardCache.delete(dir)
      return null
    }
    const fallbackWorkspaceRoot = findLiveAgentWorkspaceRoot(this.ctx, trimmed)
    return this.coldBoardCache.getOrLoad({
      dir,
      swarmId: trimmed,
      ...(fallbackWorkspaceRoot !== undefined ? { fallbackWorkspaceRoot } : {}),
    })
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
    if (this.disposed || this.disposedAgents.has(rootAgent)) {
      throw new Error('SwarmBeat root session is no longer active.')
    }

    const sessionId = rootAgent.id
    let activation = this.activations.get(sessionId)
    if (!activation) {
      activation = this.activateRoot(rootAgent, { autoRehydrate: false })
      this.activations.set(sessionId, activation)
    }
    try {
      let entry = await activation
      if (entry === null) {
        if (this.disposed || this.disposedAgents.has(rootAgent)) {
          throw new Error('SwarmBeat root session is no longer active.')
        }
        const current = this.activations.get(sessionId)
        const reopened =
          current !== undefined && current !== activation
            ? current
            : this.activateRoot(rootAgent, { autoRehydrate: false })
        this.activations.set(sessionId, reopened)
        activation = reopened
        entry = await reopened
      }
      if (entry === null) {
        throw new Error('SwarmBeat root session is no longer active.')
      }
      this.enqueueCoordinatorGoal(rootAgent, rawGoal, commandName)
      return { swarmId: entry.orchestrator.swarmId, orchestrator: entry.orchestrator }
    } finally {
      if (this.activations.get(sessionId) === activation) this.activations.delete(sessionId)
    }
  }

  private rehydrateLiveRoots(): void {
    if (this.disposed || !this.readPluginConfig().enabled) return
    const agents = lookupOptionalService(this.ctx, 'agents')
    if (agents === undefined || typeof agents.list !== 'function') return
    for (const agent of agents.list()) {
      void this.rehydrateRootIfUnfinished(agent)
    }
  }

  private async rehydrateRootIfUnfinished(agent: Agent): Promise<void> {
    let sessionId = 'unknown'
    let activation: Promise<SwarmEntry | null> | undefined
    try {
      sessionId = agent.id
      for (;;) {
        if (
          this.disposed ||
          this.disposedAgents.has(agent) ||
          !this.readPluginConfig().enabled ||
          !this.isRootSession(agent) ||
          !isSafeSwarmId(sessionId)
        ) {
          return
        }
        const existingSwarmId = this.sessionToSwarm.get(sessionId)
        if (existingSwarmId !== undefined) {
          const existing = this.swarms.get(existingSwarmId)
          if (existing !== undefined) {
            if (existing.rootAgent === agent) return
            this.disposeSwarmForRoot(sessionId)
          }
        }
        const dir = resolveSwarmRootDir(this.pluginConfigSource, sessionId)
        if (readPersistedSwarmStatus(dir) !== 'unfinished') {
          return
        }
        const inFlight = this.activations.get(sessionId)
        const joinedOther = inFlight !== undefined && inFlight !== activation
        if (joinedOther) {
          activation = inFlight
        } else {
          const started = this.activateRoot(agent, { autoRehydrate: true })
          this.activations.set(sessionId, started)
          activation = started
        }
        const entry = await activation
        if (this.activations.get(sessionId) === activation) {
          this.activations.delete(sessionId)
        }
        if (entry !== null && entry.rootAgent === agent) {
          return
        }
        if (!joinedOther) {
          return
        }
      }
    } catch (error) {
      this.warnAutoRehydrate(sessionId, error)
    } finally {
      if (activation !== undefined && this.activations.get(sessionId) === activation) {
        this.activations.delete(sessionId)
      }
    }
  }

  private warnAutoRehydrate(sessionId: string, error: unknown): void {
    const detail = error instanceof Error ? error.message : String(error)
    const message = `swarm auto-rehydrate failed for ${sessionId}: ${detail}`
    if (typeof this.ctx.logger?.warn === 'function') this.ctx.logger.warn(message)
    else process.stderr.write(`${message}\n`)
  }

  private async activateRoot(
    rootAgent: Agent,
    options: { readonly autoRehydrate?: boolean } = {},
  ): Promise<SwarmEntry | null> {
    const existingSwarmId = this.sessionToSwarm.get(rootAgent.id)
    if (existingSwarmId !== undefined) {
      const existing = this.swarms.get(existingSwarmId)
      if (existing !== undefined) {
        if (existing.rootAgent !== rootAgent) {
          this.disposeSwarmForRoot(rootAgent.id)
        } else if (existing.orchestrator.board.finished || existing.orchestrator.isFinishing()) {
          if (options.autoRehydrate === true) {
            return existing
          }
          const model = rootAgent.model.current()?.model
          try {
            await existing.orchestrator.reopen(model !== undefined ? { model } : {})
          } catch (error) {
            if (!this.disposed && !this.disposedAgents.has(rootAgent)) throw error
          }
          if (this.disposed || this.disposedAgents.has(rootAgent)) {
            this.disposeSwarmForRoot(rootAgent.id, rootAgent)
            return null
          }
          return existing
        } else {
          return existing
        }
      }
    }

    const entry = await mountSwarmEntry({
      ctx: this.ctx,
      pluginConfig: this.pluginConfigSource,
      rootAgent,
      autoRehydrate: options.autoRehydrate === true,
      isInactiveRoot: () => this.disposed || this.disposedAgents.has(rootAgent),
      onChildRegistered: (childId) => {
        this.knownChildSessions.add(childId)
      },
      onChildUnregistered: (childId) => {
        this.knownChildSessions.delete(childId)
      },
    })
    if (entry === null) return null

    this.swarms.set(entry.rootSessionId, entry)
    this.sessionToSwarm.set(rootAgent.id, entry.rootSessionId)
    this.coldBoardCache.deleteBySwarmId(entry.rootSessionId)
    const readers = this.waitingReaders.get(entry.rootSessionId)
    this.waitingReaders.delete(entry.rootSessionId)
    for (const listener of readers ?? []) listener(entry.orchestrator.board)

    return entry
  }

  private disposeSwarmForRoot(rootSessionId: string, disposedAgent?: Agent): void {
    const swarmId = this.sessionToSwarm.get(rootSessionId)
    if (swarmId === undefined) return
    const entry = this.swarms.get(swarmId)
    if (entry === undefined) {
      if (disposedAgent === undefined) this.sessionToSwarm.delete(rootSessionId)
      return
    }
    if (disposedAgent !== undefined && entry.rootAgent !== disposedAgent) return
    this.swarms.delete(swarmId)
    this.sessionToSwarm.delete(rootSessionId)
    entry.adapter.dispose()
    entry.orchestrator.close()
  }

  private isRootSession(agent: Agent): boolean {
    if (this.knownChildSessions.has(agent.id)) return false
    const header = agent.session.header as {
      readonly origin?: string
      readonly parentSession?: string
    }
    return header.origin === undefined && header.parentSession === undefined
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

  private cleanupAll(): void {
    this.disposed = true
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
    this.coldBoardCache.clear()
    this.swarms.clear()
    this.sessionToSwarm.clear()
    this.knownChildSessions.clear()
  }
}
