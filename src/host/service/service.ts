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
import {
  createSessionExecutorRepository,
  createTurnIndexRepository,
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
import {
  handleServiceAgentCreated,
  rehydrateLiveRootAgents,
  rehydrateRootAgent,
} from './rehydrate.ts'
import { registerServiceWorkspaceLifecycleHooks } from './lifecycle.ts'
import { createRootDirectBridge, type TellWorkerResult } from './tell.ts'
import {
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
  private readonly pendingAborts = new Map<string, AbortController>()
  private readonly bySession = new Map<string, string>()
  private readonly waiters = new Map<string, Set<(live: Board) => void>>()
  private readonly children = new Set<string>()
  private readonly stopEpochs = new Map<string, number>()
  private readonly gone = new WeakSet<Agent>()
  private readonly cold = new ColdBoardCache()
  private readonly direct = createRootDirectBridge({
    isEnabled: () => !this.disposed && this.readCfg().enabled,
    isRoot: (agent) => this.isRoot(agent),
    pending: this.pending,
    getEntryBySession: (id) => this.getEntryBySession(id),
    getBoard: (id) => this.getBoard(id),
  })
  private readonly teardowns: Array<() => void> = []
  private ioRuntime: HostIo | null = null
  private migration: StorageMigration | null = null
  private sessionExecutor: SessionExecutorService | null = null
  private turnIndex: TurnIndexService | null = null
  private ownsIo = false
  private ownsMigration = false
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
    this.sessionExecutor = createSessionExecutorService(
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
    this.turnIndex = createTurnIndexService(
      this.ctx,
      createTurnIndexRepository(io, {
        resolveBoardDir: (id) => resolveSwarmRootDir(this.cfg, id),
        getSchema: () => migration.getSqliteComponentSchema('turn_index'),
      }),
    )
    const lifecycleDisposer = registerServiceWorkspaceLifecycleHooks({
      ctx: this.ctx,
      cfg: this.cfg,
      isDisposed: () => this.disposed,
      swarms: this.swarms,
      bySession: this.bySession,
      pending: this.pending,
      pendingAborts: this.pendingAborts,
      stopEpochs: this.stopEpochs,
      cold: this.cold,
      migration: () => this.migration,
      sessionExecutor: () => this.sessionExecutor,
      turnIndex: () => this.turnIndex,
    })
    this.teardowns.push(
      ...(lifecycleDisposer !== undefined ? [lifecycleDisposer] : []),
      () => this.sessionExecutor?.dispose(),
      () => this.turnIndex?.dispose(),
      () => this.direct.dispose(),
      migration.onBoardInvalidated((dir) => this.cold.delete(dir)),
      registerSwarmProjection(this.ctx),
      this.ctx.on('agent/created', async ({ agent, source }) => {
        await handleServiceAgentCreated({
          ctx: this.ctx,
          cfg: this.cfg,
          agent,
          source,
          isRoot: (a) => this.isRoot(a),
          canCheckResume: () => !this.disposed && this.readCfg().enabled,
          isSwarmMounted: (rootId) => this.swarms.has(rootId),
          migration: () => this.migration,
          rehydrateRoot: (a) => this.rehydrateRoot(a),
          onRootAgent: (a) => this.direct.hookRoot(a),
        })
      }),
      this.ctx.on('agent/disposed', ({ agent }) => {
        this.gone.add(agent)
        this.direct.unhookRoot(agent)
        this.disposeRoot(agent.id, agent)
      }),
    )
    rehydrateLiveRootAgents({
      ctx: this.ctx,
      isActive: () => !this.disposed && this.readCfg().enabled,
      isRoot: (a) => this.isRoot(a),
      onRootAgent: (a) => this.direct.hookRoot(a),
      rehydrateRoot: (a) => this.rehydrateRoot(a),
    })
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
    const fallbackWorkspaceRoot = findLiveAgentWorkspaceRoot(this.ctx, trimmed)
    const formatPolicy = this.migration?.getBoardFormatPolicy()
    return this.cold.loadIfPersisted({
      dir: resolveSwarmRootDir(this.cfg, trimmed),
      swarmId: trimmed,
      ...(fallbackWorkspaceRoot !== undefined ? { fallbackWorkspaceRoot } : {}),
      ...(formatPolicy !== undefined ? { formatPolicy } : {}),
    })
  }

  onBoardActivation(swarmId: string, listener: (live: Board) => void): () => void {
    const readers = this.waiters.get(swarmId)
    if (readers === undefined) this.waiters.set(swarmId, new Set([listener]))
    else readers.add(listener)
    return () => {
      const current = this.waiters.get(swarmId)
      current?.delete(listener)
      if (current?.size === 0) this.waiters.delete(swarmId)
    }
  }

  orchestratorForSession = (sessionId: string): SwarmOrchestrator | null =>
    this.getEntryBySession(sessionId)?.orchestrator ?? null
  getSessionExecutor = (): SessionExecutorPort | null => this.sessionExecutor
  getTurnIndex = (): TurnIndexPort | null => this.turnIndex
  assertRootSessionForSettings(agent: Agent): void {
    if (!this.isRoot(agent))
      throw new Error(
        `/${SWARM_PRIMARY_COMMAND} ${SWARM_SETTINGS_SUBCOMMAND} can only be opened from a root session.`,
      )
  }

  async activateForAgent(
    rootAgent: Agent,
    rawGoal = '',
    commandName: SwarmRegisteredCommand = SWARM_PRIMARY_COMMAND,
  ): Promise<{ readonly swarmId: string; readonly orchestrator: SwarmOrchestrator }> {
    if (!this.readCfg().enabled) throw new Error('SwarmBeat plugin is disabled in configuration')
    if (!isSwarmRegisteredCommand(commandName)) {
      throw new Error(
        `Unsupported SwarmBeat command "${String(commandName)}". Expected one of: ${SWARM_REGISTERED_COMMANDS.map((name) => `/${name}`).join(', ')}.`,
      )
    }
    if (!this.isRoot(rootAgent))
      throw new Error(`/${SWARM_PRIMARY_COMMAND} can only be activated from a root session.`)
    this.direct.hookRoot(rootAgent)
    const sessionId = rootAgent.id
    const expectedEpoch = this.stopEpochOf(sessionId)
    const assertReady = () => {
      if (this.stopEpochOf(sessionId) !== expectedEpoch)
        throw new Error('SwarmBeat root session activation was cancelled.')
      if (this.isInactive(rootAgent)) throw new Error('SwarmBeat root session is no longer active.')
    }
    assertReady()
    let activation = this.pending.get(sessionId)
    if (!activation) {
      activation = this.activateRoot(rootAgent, { autoRehydrate: false, expectedEpoch })
      this.pending.set(sessionId, activation)
    }
    try {
      let entry = await activation
      assertReady()
      if (entry === null) {
        const current = this.pending.get(sessionId)
        activation =
          current !== undefined && current !== activation
            ? current
            : this.activateRoot(rootAgent, { autoRehydrate: false, expectedEpoch })
        this.pending.set(sessionId, activation)
        entry = await activation
        assertReady()
      }
      if (entry === null || entry.orchestrator.isClosed())
        throw new Error('SwarmBeat root session is no longer active.')
      enqueueCoordinatorGoal(rootAgent, rawGoal, commandName)
      return { swarmId: entry.orchestrator.swarmId, orchestrator: entry.orchestrator }
    } finally {
      if (this.pending.get(sessionId) === activation) this.pending.delete(sessionId)
    }
  }

  tellForAgent = (rootAgent: Agent, rawInput: string): Promise<TellWorkerResult> =>
    this.direct.tellForAgent(rootAgent, rawInput)

  private getEntryBySession = (sessionId: string): SwarmEntry | undefined => {
    const swarmId = this.bySession.get(sessionId)
    return swarmId !== undefined ? this.swarms.get(swarmId) : undefined
  }

  private rehydrateRoot(agent: Agent): Promise<void> {
    return rehydrateRootAgent(
      this.ctx,
      this.migration,
      this.pending,
      this.stopEpochs,
      agent,
      () => !this.isInactive(agent) && this.readCfg().enabled && this.isRoot(agent),
      (id) => this.getEntryBySession(id),
      (id) => this.disposeRoot(id),
      (id) => resolveSwarmRootDir(this.cfg, id),
      (expectedEpoch) => this.activateRoot(agent, { autoRehydrate: true, expectedEpoch }),
    )
  }

  private async activateRoot(
    rootAgent: Agent,
    options: { readonly autoRehydrate?: boolean; readonly expectedEpoch?: number } = {},
  ): Promise<SwarmEntry | null> {
    const expectedEpoch = options.expectedEpoch ?? this.stopEpochOf(rootAgent.id)
    const abort = new AbortController()
    this.pendingAborts.set(rootAgent.id, abort)
    const isCancelled = (): boolean =>
      abort.signal.aborted ||
      this.isInactive(rootAgent) ||
      this.stopEpochOf(rootAgent.id) !== expectedEpoch
    try {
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
            if (!isCancelled()) throw error
          }
          if (isCancelled()) {
            this.disposeRoot(rootAgent.id, rootAgent)
            return null
          }
          return existing
        } else return existing
      }
      if (this.sessionExecutor !== null) {
        await this.sessionExecutor.prepareRoot(rootAgent, abort.signal)
        if (isCancelled()) return null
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
        isInactiveRoot: isCancelled,
        signal: abort.signal,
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
      if (isCancelled()) {
        const release = entry.adapter.disposeAndRelease()
        entry.orchestrator.close()
        await release
        return null
      }
      this.swarms.set(entry.rootSessionId, entry)
      this.bySession.set(rootAgent.id, entry.rootSessionId)
      this.cold.deleteBySwarmId(entry.rootSessionId)
      const readers = this.waiters.get(entry.rootSessionId)
      this.waiters.delete(entry.rootSessionId)
      for (const listener of readers ?? []) listener(entry.orchestrator.board)
      return entry
    } finally {
      if (this.pendingAborts.get(rootAgent.id) === abort) this.pendingAborts.delete(rootAgent.id)
    }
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
  private stopEpochOf = (id: string): number => this.stopEpochs.get(id) ?? 0
  private isInactive = (agent: Agent): boolean => this.disposed || this.gone.has(agent)
  private isRoot = (agent: Agent): boolean => isRootAgentSession(this.children, agent)

  private cleanupAll(): Promise<void> | void {
    this.disposed = true
    for (const abort of this.pendingAborts.values()) abort.abort(new Error('SwarmBeat disposed'))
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
    this.waiters.clear()
    this.swarms.clear()
    this.bySession.clear()
    this.children.clear()
    this.stopEpochs.clear()
    this.pendingAborts.clear()
    this.cold.clear()
    return ownedIo?.dispose()
  }
}
