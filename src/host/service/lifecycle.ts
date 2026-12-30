import type { Context } from '@deepseek-ai/cordis'
import { deriveMemberState, isSafeSwarmId, memberWorkspacesOf } from '@shared'
import {
  lookupDshRuntimeProvider,
  type DshWorkspaceActivityEntry,
  type DshWorkspaceActivityItem,
} from '@host/adapter'
import { inspectBoardForPurge, purgeBoardDirectory, type StorageMigration } from '@host/persistence'
import { errorMessage, isSamePath } from '@host/platform'
import { reclaimPrivateWorkspaces } from '@host/workspace'
import { resolveSwarmRootDir, type SwarmPluginConfigSource } from '../config.ts'
import type { ColdBoardCache } from './cache.ts'
import type { SessionExecutorService } from './executor.ts'
import { findLiveAgentWorkspaceRoot, type SwarmEntry } from './mount.ts'
import type { TurnIndexService } from './turns.ts'

export const WORKSPACE_STOP_RELEASE_BUDGET_MS = 2_400

export interface WorkspaceLifecycleDeps {
  readonly ctx: Context
  readonly cfg: SwarmPluginConfigSource
  readonly isDisposed: () => boolean
  readonly swarms: Map<string, SwarmEntry>
  readonly bySession: Map<string, string>
  readonly pending: ReadonlyMap<string, Promise<SwarmEntry | null>>
  readonly pendingAborts: ReadonlyMap<string, AbortController>
  readonly stopEpochs: Map<string, number>
  readonly cold: ColdBoardCache
  readonly migration: () => StorageMigration | null
  readonly sessionExecutor: () => SessionExecutorService | null
  readonly turnIndex: () => TurnIndexService | null
}

export function reportWorkspaceSwarmActivity(
  sessionId: string,
  entry: SwarmEntry | undefined,
): readonly DshWorkspaceActivityItem[] {
  const orch = entry?.orchestrator
  if (!orch || orch.isClosed() || orch.board.finished) return []
  const items: DshWorkspaceActivityEntry[] = []
  const seen = new Set<string>()
  for (const m of orch.board.allMembers()) {
    if (m.killed || m.retired) continue
    const unconfirmedStop =
      m.manual_pause?.state === 'stopping' || m.manual_pause?.state === 'unconfirmed'
    const activeWorking =
      !m.paused && m.manual_pause?.state !== 'paused' && deriveMemberState(m) === 'working'
    if (!unconfirmedStop && !activeWorking) continue
    const id = m.dsh_session_id ?? m.conversation_id ?? `${sessionId}:${m.name}`
    if (!seen.has(id)) {
      seen.add(id)
      items.push({ id, label: `@${m.name}` })
    }
  }
  if (orch.wake.hasPendingWakes()) items.push({ id: `${sessionId}:wake`, label: 'swarm wakeup' })
  if (orch.hasActiveMonitor()) items.push({ id: `${sessionId}:monitor`, label: 'swarm monitor' })
  return items.length > 0 ? [{ kind: 'subagent', items }] : []
}

export function stopMountedSwarm(
  deps: Pick<WorkspaceLifecycleDeps, 'swarms' | 'bySession' | 'cold'>,
  rootSessionId: string,
): Promise<void> | null {
  const swarmId = deps.bySession.get(rootSessionId)
  if (swarmId === undefined) return null
  deps.bySession.delete(rootSessionId)
  const entry = deps.swarms.get(swarmId)
  if (entry === undefined) return null
  deps.swarms.delete(swarmId)
  deps.cold.deleteBySwarmId(swarmId)
  const release = entry.adapter.disposeAndRelease()
  entry.orchestrator.close()
  return release
}

export async function stopWorkspaceSwarms(
  deps: Pick<
    WorkspaceLifecycleDeps,
    'ctx' | 'swarms' | 'bySession' | 'pending' | 'pendingAborts' | 'stopEpochs' | 'cold'
  >,
  sessionIds: readonly string[],
): Promise<void> {
  const releases: Promise<unknown>[] = []
  const stopped: string[] = []
  for (const id of new Set(sessionIds)) {
    if (typeof id !== 'string' || !id) continue
    const inFlight = deps.pending.get(id)
    const abort = deps.pendingAborts.get(id)
    if (inFlight === undefined && abort === undefined && !deps.bySession.has(id)) continue
    deps.stopEpochs.set(id, (deps.stopEpochs.get(id) ?? 0) + 1)
    abort?.abort(new Error('SwarmBeat root session stopped'))
    stopped.push(id)
    const release = stopMountedSwarm(deps, id)
    if (release !== null) releases.push(release)
    if (inFlight !== undefined) {
      releases.push(inFlight.catch(() => null).then(() => stopMountedSwarm(deps, id)))
    }
  }
  if (releases.length === 0) return
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      Promise.allSettled(releases),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true
          resolve()
        }, WORKSPACE_STOP_RELEASE_BUDGET_MS)
        timer.unref?.()
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
  if (timedOut) {
    deps.ctx.logger?.warn(
      `SwarmBeat workspace/session-stop release exceeded ${String(WORKSPACE_STOP_RELEASE_BUDGET_MS)}ms for ${stopped.join(', ')}`,
    )
  }
}

async function deleteSingleWorkspaceSwarm(
  deps: WorkspaceLifecycleDeps,
  sessionId: string,
): Promise<void> {
  const mappedId = deps.bySession.get(sessionId)
  const liveEntry =
    deps.swarms.get(sessionId) ?? (mappedId !== undefined ? deps.swarms.get(mappedId) : undefined)
  let workspaceRoot = liveEntry?.orchestrator.workspaces.root
  const liveWorkspaces = liveEntry
    ? liveEntry.orchestrator.board.allMembers().flatMap((m) => memberWorkspacesOf(m))
    : []

  if (liveEntry !== undefined || deps.pending.has(sessionId) || deps.bySession.has(sessionId)) {
    await stopWorkspaceSwarms(deps, [sessionId])
  }

  const boardDir = resolveSwarmRootDir(deps.cfg, sessionId)
  const invalidate = () => {
    deps.cold.delete(boardDir)
    deps.cold.deleteBySwarmId(sessionId)
    deps.migration()?.notifyBoardInvalidated(boardDir)
  }
  invalidate()

  const failures: string[] = []
  const runStep = async (label: string, work: () => Promise<void>): Promise<void> => {
    try {
      await work()
    } catch (error) {
      failures.push(`${label}: ${errorMessage(error)}`)
    }
  }

  await runStep('turn index', async () => {
    await deps.turnIndex()?.deleteRootSession(sessionId)
  })
  await runStep('session executor', async () => {
    await deps.sessionExecutor()?.deleteRootSession(sessionId)
  })
  await runStep('board purge', async () => {
    const inspected = inspectBoardForPurge(
      boardDir,
      sessionId,
      deps.migration()?.getBoardFormatPolicy(),
    )
    if (!inspected.exists) return
    workspaceRoot ??= inspected.workspaceRoot ?? findLiveAgentWorkspaceRoot(deps.ctx, sessionId)
    const { preserved } = await reclaimPrivateWorkspaces({
      baseDir: boardDir,
      ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
      workspaces: [...liveWorkspaces, ...inspected.workspaces],
    })
    const purged = await purgeBoardDirectory(boardDir)
    const warnedPaths: string[] = []
    for (const item of preserved) {
      warnedPaths.push(item.path)
      deps.ctx.logger?.warn(
        `SwarmBeat preserved Private root ${item.path} while deleting session ${sessionId}: ${item.reason}`,
      )
    }
    for (const leftover of purged.remainingWorkspaces) {
      if (warnedPaths.some((seen) => isSamePath(seen, leftover.path))) continue
      deps.ctx.logger?.warn(
        `SwarmBeat preserved Private root ${leftover.path} while deleting session ${sessionId}: untracked or unverified Private root`,
      )
    }
  })
  invalidate()

  if (failures.length > 0) {
    deps.ctx.logger?.warn(
      `SwarmBeat workspace/session-deleted cleanup failed for ${sessionId}: ${failures.join('; ')}`,
    )
  }
}

export async function deleteWorkspaceSwarms(
  deps: WorkspaceLifecycleDeps,
  sessionIds: readonly string[],
): Promise<void> {
  for (const id of new Set(sessionIds)) {
    if (deps.isDisposed()) return
    if (!isSafeSwarmId(id)) continue
    try {
      await deleteSingleWorkspaceSwarm(deps, id)
    } catch (error) {
      deps.ctx.logger?.warn(
        `SwarmBeat workspace/session-deleted cleanup failed for ${id}: ${errorMessage(error)}`,
      )
    }
  }
}

export function registerServiceWorkspaceLifecycleHooks(
  deps: WorkspaceLifecycleDeps,
): (() => void) | undefined {
  return lookupDshRuntimeProvider(deps.ctx)?.registerWorkspaceLifecycleHooks?.(deps.ctx, {
    reportActivity: (id) =>
      deps.isDisposed() ? [] : reportWorkspaceSwarmActivity(id, deps.swarms.get(id)),
    onSessionsStopped: (ids) => stopWorkspaceSwarms(deps, ids),
    onSessionsDeleted: (ids) => deleteWorkspaceSwarms(deps, ids),
  })
}
