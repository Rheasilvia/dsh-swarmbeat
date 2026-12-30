import type { Context } from '@deepseek-ai/cordis'
import { deriveMemberState } from '@shared'
import {
  lookupDshRuntimeProvider,
  type DshWorkspaceActivityEntry,
  type DshWorkspaceActivityItem,
} from '@host/adapter'
import type { ColdBoardCache } from './cache.ts'
import type { SwarmEntry } from './mount.ts'

export const WORKSPACE_STOP_RELEASE_BUDGET_MS = 2_400

export function reportWorkspaceSwarmActivity(
  sessionId: string,
  entry: SwarmEntry | undefined,
): readonly DshWorkspaceActivityItem[] {
  const orch = entry?.orchestrator
  if (!orch || orch.isClosed() || orch.board.finished) return []
  const items: DshWorkspaceActivityEntry[] = []
  const seen = new Set<string>()
  for (const m of orch.board.allMembers()) {
    if (m.killed || m.retired || m.paused || m.manual_pause || deriveMemberState(m) !== 'working')
      continue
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
  swarms: Map<string, SwarmEntry>,
  bySession: Map<string, string>,
  cold: ColdBoardCache,
  rootSessionId: string,
): Promise<void> | null {
  const swarmId = bySession.get(rootSessionId)
  if (swarmId === undefined) return null
  bySession.delete(rootSessionId)
  const entry = swarms.get(swarmId)
  if (entry === undefined) return null
  swarms.delete(swarmId)
  cold.deleteBySwarmId(swarmId)
  const release = entry.adapter.disposeAndRelease()
  entry.orchestrator.close()
  return release
}

export async function stopWorkspaceSwarms(
  ctx: Context,
  swarms: Map<string, SwarmEntry>,
  bySession: Map<string, string>,
  pending: ReadonlyMap<string, Promise<SwarmEntry | null>>,
  stopEpochs: Map<string, number>,
  cold: ColdBoardCache,
  sessionIds: readonly string[],
): Promise<void> {
  const releases: Promise<unknown>[] = []
  const stopped: string[] = []
  for (const id of new Set(sessionIds)) {
    if (typeof id !== 'string' || !id) continue
    const inFlight = pending.get(id)
    if (inFlight === undefined && !bySession.has(id)) continue
    stopEpochs.set(id, (stopEpochs.get(id) ?? 0) + 1)
    stopped.push(id)
    const release = stopMountedSwarm(swarms, bySession, cold, id)
    if (release !== null) releases.push(release)
    if (inFlight !== undefined) {
      releases.push(
        inFlight.catch(() => null).then(() => stopMountedSwarm(swarms, bySession, cold, id)),
      )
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
    ctx.logger?.warn(
      `SwarmBeat workspace/session-stop release exceeded ${String(WORKSPACE_STOP_RELEASE_BUDGET_MS)}ms for ${stopped.join(', ')}`,
    )
  }
}

export function registerServiceWorkspaceLifecycleHooks(
  ctx: Context,
  isDisposed: () => boolean,
  swarms: Map<string, SwarmEntry>,
  bySession: Map<string, string>,
  pending: ReadonlyMap<string, Promise<SwarmEntry | null>>,
  stopEpochs: Map<string, number>,
  cold: ColdBoardCache,
): (() => void) | undefined {
  return lookupDshRuntimeProvider(ctx)?.registerWorkspaceLifecycleHooks?.(ctx, {
    reportActivity: (id) => (isDisposed() ? [] : reportWorkspaceSwarmActivity(id, swarms.get(id))),
    onSessionsStopped: (ids) =>
      stopWorkspaceSwarms(ctx, swarms, bySession, pending, stopEpochs, cold, ids),
  })
}
