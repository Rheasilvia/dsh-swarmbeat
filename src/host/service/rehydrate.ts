import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { lookupOptionalService } from '@host/compat'
import type { StorageMigration } from '@host/persistence'
import { errorMessage } from '@host/platform'
import type { SwarmPluginConfigSource } from '../config.ts'
import { assertUnmountedMemberResumeAllowed, isSafeSwarmId, type SwarmEntry } from './mount.ts'

export async function handleServiceAgentCreated(deps: {
  readonly ctx: Context
  readonly cfg: SwarmPluginConfigSource
  readonly agent: Agent
  readonly source: string
  readonly isRoot: (agent: Agent) => boolean
  readonly canCheckResume: () => boolean
  readonly isSwarmMounted: (rootId: string) => boolean
  readonly migration: () => StorageMigration | null
  readonly rehydrateRoot: (agent: Agent) => Promise<void>
  readonly onRootAgent?: (agent: Agent) => void
}): Promise<void> {
  let isRoot: boolean
  try {
    isRoot = deps.isRoot(deps.agent)
  } catch (error) {
    warnServiceRehydrate(deps.ctx, deps.agent.id, error)
    return
  }
  if (!isRoot) {
    if (!deps.canCheckResume()) return
    const formatPolicy = deps.migration()?.getBoardFormatPolicy()
    await assertUnmountedMemberResumeAllowed({
      ctx: deps.ctx,
      pluginConfig: deps.cfg,
      agent: deps.agent,
      isSwarmMounted: deps.isSwarmMounted,
      ...(formatPolicy !== undefined ? { formatPolicy } : {}),
    })
    return
  }
  deps.onRootAgent?.(deps.agent)
  if (deps.source === 'resume') await deps.rehydrateRoot(deps.agent)
}

export function warnServiceRehydrate(ctx: Context, sessionId: string, error: unknown): void {
  const message = `swarm auto-rehydrate failed for ${sessionId}: ${errorMessage(error)}`
  if (typeof ctx.logger?.warn === 'function') ctx.logger.warn(message)
  else process.stderr.write(`${message}\n`)
}

export function shouldAutoRehydrateBoard(
  ctx: Context,
  migration: StorageMigration | null,
  sessionId: string,
  dir: string,
): boolean {
  const report = migration?.inspectBoardStatus(dir)
  if (report === undefined) return false
  const canRecover =
    report.status === 'corrupt' &&
    report.diagnostic?.code === 'migration_incomplete' &&
    migration!.canAutoRecoverInterruptedBoard(dir)
  if (report.status === 'corrupt' && !canRecover) {
    warnServiceRehydrate(
      ctx,
      sessionId,
      new Error(`${report.diagnostic?.code ?? 'corrupt'} board metadata; mount skipped`),
    )
    return false
  }
  return report.status === 'unfinished' || canRecover
}

export async function rehydrateRootAgent(
  ctx: Context,
  migration: StorageMigration | null,
  pending: Map<string, Promise<SwarmEntry | null>>,
  stopEpochs: ReadonlyMap<string, number>,
  agent: Agent,
  canRun: (sessionId: string) => boolean,
  getEntry: (sessionId: string) => SwarmEntry | undefined,
  disposeRoot: (sessionId: string) => void,
  resolveDir: (sessionId: string) => string,
  activate: (expectedEpoch: number) => Promise<SwarmEntry | null>,
): Promise<void> {
  let sessionId = 'unknown'
  let activation: Promise<SwarmEntry | null> | undefined
  try {
    sessionId = agent.id
    for (;;) {
      if (!canRun(sessionId) || !isSafeSwarmId(sessionId)) return
      const existing = getEntry(sessionId)
      if (existing !== undefined) {
        if (existing.rootAgent === agent) return
        disposeRoot(sessionId)
      }
      if (!shouldAutoRehydrateBoard(ctx, migration, sessionId, resolveDir(sessionId))) return
      const expectedEpoch = stopEpochs.get(sessionId) ?? 0
      const inFlight = pending.get(sessionId)
      const joinedOther = inFlight !== undefined && inFlight !== activation
      activation = joinedOther ? inFlight : activate(expectedEpoch)
      if (!joinedOther) pending.set(sessionId, activation)
      const entry = await activation
      if (pending.get(sessionId) === activation) pending.delete(sessionId)
      if (
        (stopEpochs.get(sessionId) ?? 0) !== expectedEpoch ||
        (entry !== null && entry.rootAgent === agent) ||
        !joinedOther
      ) {
        return
      }
    }
  } catch (error) {
    warnServiceRehydrate(ctx, sessionId, error)
  } finally {
    if (activation !== undefined && pending.get(sessionId) === activation) pending.delete(sessionId)
  }
}

export function rehydrateLiveRootAgents(deps: {
  readonly ctx: Context
  readonly isActive: () => boolean
  readonly isRoot: (agent: Agent) => boolean
  readonly onRootAgent: (agent: Agent) => void
  readonly rehydrateRoot: (agent: Agent) => Promise<void>
}): void {
  if (!deps.isActive()) return
  const agents = lookupOptionalService(deps.ctx, 'agents')
  if (typeof agents?.list !== 'function') return
  for (const agent of agents.list()) {
    if (deps.isRoot(agent)) deps.onRootAgent(agent)
    void deps.rehydrateRoot(agent)
  }
}
