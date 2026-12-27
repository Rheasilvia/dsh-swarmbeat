import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  isSwarmRegisteredCommand,
  SWARM_PRIMARY_COMMAND,
  SWARM_REGISTERED_COMMANDS,
  SWARM_SETTINGS_SUBCOMMAND,
  type SwarmRegisteredCommand,
} from '@shared'
import type { Board } from '@host/board'
import { lookupOptionalService } from '@host/compat'
import {
  createSessionExecutorRepository,
  createTurnIndexRepository,
  hasPersistedBoardData,
  isBoardStorageError,
  resolveHostIo,
  resolveStorageMigration,
  type HostIo,
  type StorageMigration,
} from '@host/persistence'
import type { SwarmOrchestrator } from '@host/swarm'
import { ColdBoardCache } from './cache.ts'
import {
  readSwarmPluginConfig,
  resolveSwarmRootDir,
  type SwarmPluginConfig,
  type SwarmPluginConfigSource,
} from '../config.ts'
import { registerSwarmProjection } from '../projection.ts'
import type { SessionExecutorPort, SwarmLookupProvider, TurnIndexPort } from './ports.ts'
import { createSessionExecutorService, type SessionExecutorService } from './executor.ts'
import { createTurnIndexService, type TurnIndexService } from './turns.ts'
import { shouldAutoRehydrateBoard, warnServiceRehydrate } from './rehydrate.ts'
import {
  assertUnmountedMemberResumeAllowed,
  enqueueCoordinatorGoal,
  findLiveAgentWorkspaceRoot,
  isRootAgentSession,
  isSafeSwarmId,
  mountSwarmEntry,
  type SwarmEntry,
} from './mount.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    agySwarm: AgySwarmService
  }
}

export class AgySwarmService extends Service implements SwarmLookupProvider {
  private readonly cfg: SwarmPluginConfigSource
  private readonly swarms = new Map<string, SwarmEntry>()
  private readonly pending = new Map<string, Promise<SwarmEntry | null>>()
  private readonly bySession = new Map<string, string>()
  private readonly waiters = new Map<string, Set<(live: Board) => void>>()
  private readonly children = new Set<string>()
  private readonly gone = new WeakSet<Agent>()
  private readonly cold = new ColdBoardCache()
  private readonly teardowns: Array<() => void> = []
  private ioRuntime: HostIo | null = null
  private ownsIo = false
  private migration: StorageMigration | null = null
  private ownsMigration = false
  private sessionExecutor: SessionExecutorService | null = null
  private turnIndex: TurnIndexService | null = null
  private disposed = false

  constructor(ctx: Context, config: SwarmPluginConfigSource) {
    super(ctx, 'agySwarm')
    this.cfg = config
  }

  private readCfg = (): SwarmPluginConfig => readSwarmPluginConfig(this.cfg)

  protected [Service.init](): void {
    const { io, owned: ownsIo } = resolveHostIo(this.ctx)
    const { migration, owned: ownsMigration } = resolveStorageMigration(this.ctx, io)
    this.ioRuntime = io
    this.ownsIo = ownsIo
    this.migration = migration
    this.ownsMigration = ownsMigration
    const executor = createSessionExecutorService(
      this.ctx,
      {
        repository: createSessionExecutorRepository(io, () =>
          migration.getSqliteComponentSchema('executor'),
        ),
        confirmSessionDurable: (agent, signal) => io.confirmSessionDurable(agent, signal),
        isAvailable: () => io.hasProfile(),
        getStoreState: () => migration.getSqliteComponentStatus('executor').state,
      },
      (agent) => this.isRoot(agent),
    )
    const turnIndex = createTurnIndexService(
      this.ctx,
      createTurnIndexRepository(io, {
        resolveBoardDir: (id) => resolveSwarmRootDir(this.cfg, id),
        getSchema: () => migration.getSqliteComponentSchema('turn_index'),
      }),
    )
    this.sessionExecutor = executor
    this.turnIndex = turnIndex
    this.teardowns.push(
      () => executor.dispose(),
      () => turnIndex.dispose(),
      migration.onBoardInvalidated((dir) => this.cold.delete(dir)),
      registerSwarmProjection(this.ctx),
      this.ctx.on('agent/created', async ({ agent, source }) => {
        let isRoot: boolean
        try {
          isRoot = this.isRoot(agent)
        } catch (error) {
          warnServiceRehydrate(this.ctx, agent.id, error)
          return
        }
        if (!isRoot) {
          if (!this.disposed && this.readCfg().enabled) {
            await assertUnmountedMemberResumeAllowed({
              ctx: this.ctx,
              pluginConfig: this.cfg,
              agent,
              isSwarmMounted: (rootId) => this.swarms.has(rootId),
              ...(this.migration !== null
                ? { formatPolicy: this.migration.getBoardFormatPolicy() }
                : {}),
            })
          }
          return
        }
        if (source === 'resume') await this.rehydrateRoot(agent)
      }),
      this.ctx.on('agent/disposed', ({ agent }) => {
        this.gone.add(agent)
        this.disposeRoot(agent.id, agent)
      }),
    )
    this.rehydrateLiveRoots()
    this.ctx.effect(() => () => this.cleanupAll())
  }

  getSwarm(swarmId?: string | null): SwarmOrchestrator | null {
    if (swarmId) return this.swarms.get(swarmId)?.orchestrator ?? null
    return this.swarms.size === 1 ? (this.swarms.values().next().value?.orchestrator ?? null) : null
  }

  getBoard(swarmId?: string | null): Board | null {
    const active = this.getSwarm(swarmId)
    if (active !== null) return active.board
    const trimmed = swarmId?.trim()
    if (!isSafeSwarmId(trimmed)) return null
    const dir = resolveSwarmRootDir(this.cfg, trimmed)
    if (!hasPersistedBoardData(dir)) {
      this.cold.delete(dir)
      return null
    }
    const fallbackWorkspaceRoot = findLiveAgentWorkspaceRoot(this.ctx, trimmed)
    const formatPolicy = this.migration?.getBoardFormatPolicy()
    try {
      return this.cold.getOrLoad({
        dir,
        swarmId: trimmed,
        ...(fallbackWorkspaceRoot !== undefined ? { fallbackWorkspaceRoot } : {}),
        ...(formatPolicy !== undefined ? { formatPolicy } : {}),
      })
    } catch (error) {
      if (isBoardStorageError(error)) this.cold.delete(dir)
      throw error
    }
  }

  onBoardActivation(swarmId: string, listener: (live: Board) => void): () => void {
    const readers = this.waiters.get(swarmId) ?? new Set<(live: Board) => void>()
    readers.add(listener)
    this.waiters.set(swarmId, readers)
    return () => {
      readers.delete(listener)
      if (readers.size === 0) this.waiters.delete(swarmId)
    }
  }

  orchestratorForSession = (sessionId: string): SwarmOrchestrator | null =>
    this.getEntryBySession(sessionId)?.orchestrator ?? null
  getSessionExecutor = (): SessionExecutorPort | null => this.sessionExecutor
  getTurnIndex = (): TurnIndexPort | null => this.turnIndex
  assertRootSessionForSettings(agent: Agent): void {
    if (!this.isRoot(agent)) {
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
    if (!this.readCfg().enabled) throw new Error('SwarmBeat plugin is disabled in configuration')
    if (!isSwarmRegisteredCommand(commandName)) {
      const candidate: unknown = commandName
      throw new Error(
        `Unsupported SwarmBeat command "${String(candidate)}". Expected one of: ${SWARM_REGISTERED_COMMANDS.map((name) => `/${name}`).join(', ')}.`,
      )
    }
    if (!this.isRoot(rootAgent)) {
      throw new Error(`/${SWARM_PRIMARY_COMMAND} can only be activated from a root session.`)
    }
    const assertActive = () => {
      if (this.isInactive(rootAgent)) throw new Error('SwarmBeat root session is no longer active.')
    }
    assertActive()
    const sessionId = rootAgent.id
    let activation = this.pending.get(sessionId)
    if (!activation) {
      activation = this.activateRoot(rootAgent, { autoRehydrate: false })
      this.pending.set(sessionId, activation)
    }
    try {
      let entry = await activation
      if (entry === null) {
        assertActive()
        const current = this.pending.get(sessionId)
        activation =
          current !== undefined && current !== activation
            ? current
            : this.activateRoot(rootAgent, { autoRehydrate: false })
        this.pending.set(sessionId, activation)
        entry = await activation
      }
      if (entry === null) throw new Error('SwarmBeat root session is no longer active.')
      enqueueCoordinatorGoal(rootAgent, rawGoal, commandName)
      return { swarmId: entry.orchestrator.swarmId, orchestrator: entry.orchestrator }
    } finally {
      if (this.pending.get(sessionId) === activation) this.pending.delete(sessionId)
    }
  }

  private rehydrateLiveRoots(): void {
    if (this.disposed || !this.readCfg().enabled) return
    const agents = lookupOptionalService(this.ctx, 'agents')
    if (typeof agents?.list !== 'function') return
    for (const agent of agents.list()) void this.rehydrateRoot(agent)
  }

  private getEntryBySession(sessionId: string): SwarmEntry | undefined {
    const swarmId = this.bySession.get(sessionId)
    return swarmId !== undefined ? this.swarms.get(swarmId) : undefined
  }

  private async rehydrateRoot(agent: Agent): Promise<void> {
    let sessionId = 'unknown'
    let activation: Promise<SwarmEntry | null> | undefined
    try {
      sessionId = agent.id
      for (;;) {
        if (
          this.isInactive(agent) ||
          !this.readCfg().enabled ||
          !this.isRoot(agent) ||
          !isSafeSwarmId(sessionId)
        ) {
          return
        }
        const existing = this.getEntryBySession(sessionId)
        if (existing !== undefined) {
          if (existing.rootAgent === agent) return
          this.disposeRoot(sessionId)
        }
        if (
          !shouldAutoRehydrateBoard(
            this.ctx,
            this.migration,
            sessionId,
            resolveSwarmRootDir(this.cfg, sessionId),
          )
        ) {
          return
        }
        const inFlight = this.pending.get(sessionId)
        const joinedOther = inFlight !== undefined && inFlight !== activation
        activation = joinedOther ? inFlight : this.activateRoot(agent, { autoRehydrate: true })
        if (!joinedOther) this.pending.set(sessionId, activation)
        const entry = await activation
        if (this.pending.get(sessionId) === activation) this.pending.delete(sessionId)
        if ((entry !== null && entry.rootAgent === agent) || !joinedOther) return
      }
    } catch (error) {
      warnServiceRehydrate(this.ctx, sessionId, error)
    } finally {
      if (activation !== undefined && this.pending.get(sessionId) === activation) {
        this.pending.delete(sessionId)
      }
    }
  }

  private async activateRoot(
    rootAgent: Agent,
    options: { readonly autoRehydrate?: boolean } = {},
  ): Promise<SwarmEntry | null> {
    const existing = this.getEntryBySession(rootAgent.id)
    if (existing !== undefined) {
      if (existing.rootAgent !== rootAgent) {
        this.disposeRoot(rootAgent.id)
      } else if (existing.orchestrator.board.finished || existing.orchestrator.isFinishing()) {
        if (options.autoRehydrate === true) return existing
        const model = rootAgent.model.current()?.model
        try {
          await existing.orchestrator.reopen(model !== undefined ? { model } : {})
        } catch (error) {
          if (!this.isInactive(rootAgent)) throw error
        }
        if (this.isInactive(rootAgent)) {
          this.disposeRoot(rootAgent.id, rootAgent)
          return null
        }
        return existing
      } else return existing
    }
    if (this.sessionExecutor !== null) {
      await this.sessionExecutor.prepareRoot(rootAgent)
      if (this.isInactive(rootAgent)) return null
    }
    const entry = await mountSwarmEntry({
      ctx: this.ctx,
      pluginConfig: this.cfg,
      rootAgent,
      autoRehydrate: options.autoRehydrate === true,
      getExecutorModelConfig: () => {
        if (this.sessionExecutor === null) throw new Error('Executor settings are unavailable')
        return this.sessionExecutor.lookup(rootAgent)
      },
      isInactiveRoot: () => this.isInactive(rootAgent),
      onChildRegistered: (childId) => this.children.add(childId),
      onChildUnregistered: (childId) => this.children.delete(childId),
      onStateChanged: (snapshot) => this.turnIndex?.recordConfirmedState(rootAgent, snapshot),
      ...(this.migration !== null
        ? {
            formatPolicy: this.migration.getBoardFormatPolicy(),
            onMigrationInvalidated: (dir) => this.migration?.notifyBoardInvalidated(dir),
          }
        : {}),
    })
    if (entry === null) return null
    this.swarms.set(entry.rootSessionId, entry)
    this.bySession.set(rootAgent.id, entry.rootSessionId)
    this.cold.deleteBySwarmId(entry.rootSessionId)
    const readers = this.waiters.get(entry.rootSessionId)
    this.waiters.delete(entry.rootSessionId)
    for (const listener of readers ?? []) listener(entry.orchestrator.board)
    return entry
  }

  private disposeRoot(rootSessionId: string, disposedAgent?: Agent): void {
    const swarmId = this.bySession.get(rootSessionId)
    if (swarmId === undefined) return
    const entry = this.swarms.get(swarmId)
    if (entry === undefined) {
      if (disposedAgent === undefined) this.bySession.delete(rootSessionId)
      return
    }
    if (disposedAgent !== undefined && entry.rootAgent !== disposedAgent) return
    this.swarms.delete(swarmId)
    this.bySession.delete(rootSessionId)
    entry.adapter.dispose()
    entry.orchestrator.close()
  }
  private isInactive = (agent: Agent): boolean => this.disposed || this.gone.has(agent)
  private isRoot = (agent: Agent): boolean => isRootAgentSession(this.children, agent)

  private cleanupAll(): Promise<void> | void {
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
    this.sessionExecutor = this.turnIndex = null
    if (this.ownsMigration) this.migration?.dispose()
    const ownedIo = this.ownsIo ? this.ioRuntime : null
    this.migration = this.ioRuntime = null
    this.ownsMigration = this.ownsIo = false
    for (const map of [this.waiters, this.swarms, this.bySession, this.children]) map.clear()
    this.cold.clear()
    return ownedIo?.dispose()
  }
}
