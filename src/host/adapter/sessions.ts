import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { CreateMemberSpec } from '@host/swarm'
import { lookupOptionalService } from '../compat.ts'

const DSH_SUBAGENT_MAX_LENGTH = 32

function normalizeDshSubagentName(
  swarmName: string,
  existingNames: ReadonlySet<string> = new Set(),
): string {
  const dashed = swarmName
    .toLowerCase()
    .replace(/_/g, '-')
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  const letterPrefixed = /^[a-z]/.test(dashed)
    ? dashed
    : `w-${dashed.length > 0 ? dashed : 'agent'}`
  const base = letterPrefixed.slice(0, DSH_SUBAGENT_MAX_LENGTH)
  const reservedLeadAdjusted = base === 'lead' ? 'w-lead' : base

  if (!existingNames.has(reservedLeadAdjusted)) {
    return reservedLeadAdjusted
  }

  for (let suffixIndex = 2; suffixIndex < 10000; suffixIndex++) {
    const suffix = `-${String(suffixIndex)}`
    const truncated = reservedLeadAdjusted.slice(0, DSH_SUBAGENT_MAX_LENGTH - suffix.length)
    const candidate = `${truncated}${suffix}`
    if (!existingNames.has(candidate)) {
      return candidate
    }
  }
  throw new Error(`Unable to allocate unique DSH subagent name for ${swarmName}`)
}

export interface PendingMemberSetup {
  readonly spec: CreateMemberSpec
  readonly dshSubagentName: string
  readonly initialTurnViaSubagent?: boolean
}

export function drainDisposers(list: Array<() => void>): void {
  for (const dispose of list.splice(0)) {
    try {
      dispose()
    } catch {
      continue
    }
  }
}

function invokeCleanupSafe(cleanup: () => Promise<void> | void): Promise<void> {
  try {
    return Promise.resolve(cleanup()).then(
      () => undefined,
      () => undefined,
    )
  } catch {
    return Promise.resolve()
  }
}

export class DshSessionRegistry {
  readonly endedTurns = new Map<SessionId, number>()
  readonly #byMember = new Map<string, SessionId>()
  readonly #bySession = new Map<SessionId, string>()
  readonly #alloc = new Set<string>()
  readonly #subNames = new Map<string, string>()
  readonly #pending = new Map<SessionId, PendingMemberSetup>()
  #composed = new WeakSet<Agent>()
  readonly #cleanups = new Map<string, () => Promise<void> | void>()
  readonly #mDisposers = new Map<string, Array<() => void>>()
  readonly #disposers: Array<() => void> = []
  readonly #spawning = new Set<Promise<unknown>>()
  #disposed = false

  allocateSubagentName(swarmName: string): string {
    const normalized = normalizeDshSubagentName(swarmName, this.#alloc)
    this.#alloc.add(normalized)
    this.#subNames.set(swarmName.toLowerCase(), normalized)
    return normalized
  }

  releaseSubagentName(memberName: string): void {
    const lower = memberName.toLowerCase()
    const mapped = this.#subNames.get(lower)
    if (mapped !== undefined) {
      this.#alloc.delete(mapped)
      this.#subNames.delete(lower)
    }
  }

  setPendingSetup(childId: SessionId, setup: PendingMemberSetup): void {
    this.#pending.set(childId, setup)
  }

  consumePendingSetup(childId: SessionId): PendingMemberSetup | undefined {
    const setup = this.#pending.get(childId)
    if (setup !== undefined) this.#pending.delete(childId)
    return setup
  }

  #clearPending(memberName: string): readonly SessionId[] {
    const lower = memberName.toLowerCase()
    const cleared: SessionId[] = []
    for (const [childId, setup] of this.#pending.entries()) {
      if (setup.spec.name.toLowerCase() === lower) {
        this.#pending.delete(childId)
        cleared.push(childId)
      }
    }
    return cleared
  }

  bindMemberSession(memberName: string, sessionId: SessionId): void {
    if (this.#disposed) return
    const lower = memberName.toLowerCase()
    this.#byMember.set(lower, sessionId)
    this.#bySession.set(sessionId, lower)
  }

  sessionIdOf(memberName: string | null | undefined): SessionId | undefined {
    return memberName != null ? this.#byMember.get(memberName.toLowerCase()) : undefined
  }

  hasComposed(agent: Agent): boolean {
    return this.#composed.has(agent)
  }

  markComposed(agent: Agent): void {
    this.#composed.add(agent)
  }

  unmarkComposed(agent: Agent): void {
    this.#composed.delete(agent)
  }

  registerChildCleanup(memberName: string, cleanup: () => Promise<void> | void): void {
    if (this.#disposed) {
      void invokeCleanupSafe(cleanup)
      return
    }
    this.#cleanups.set(memberName.toLowerCase(), cleanup)
  }

  registerMemberDisposer(memberName: string, ...disposers: ReadonlyArray<() => void>): void {
    if (this.#disposed) {
      drainDisposers([...disposers])
      return
    }
    const lower = memberName.toLowerCase()
    const existing = this.#mDisposers.get(lower) ?? []
    existing.push(...disposers)
    this.#mDisposers.set(lower, existing)
  }

  registerDisposer(...disposers: ReadonlyArray<() => void>): void {
    if (this.#disposed) {
      drainDisposers([...disposers])
      return
    }
    this.#disposers.push(...disposers)
  }

  trackSpawn<T>(task: Promise<T>): Promise<T> {
    this.#spawning.add(task)
    void task.finally(() => this.#spawning.delete(task)).catch(() => undefined)
    return task
  }

  resolveAgentByName(ctx: Context, memberName: string | null | undefined): Agent | null {
    const sessionId = this.sessionIdOf(memberName)
    return sessionId !== undefined
      ? (lookupOptionalService(ctx, 'agents')?.get(sessionId) ?? null)
      : null
  }

  disposeMemberDisposers(memberName: string): void {
    const lower = memberName.toLowerCase()
    const disposers = this.#mDisposers.get(lower)
    if (disposers === undefined) return
    this.#mDisposers.delete(lower)
    drainDisposers(disposers)
  }

  async unbindAndStopMember(
    ctx: Context,
    memberName: string,
    beforeDispose?: (agent: Agent) => Promise<void>,
  ): Promise<void> {
    const lower = memberName.toLowerCase()
    this.#clearPending(lower)
    const agent = this.resolveAgentByName(ctx, lower)
    if (agent !== null) {
      this.#composed.delete(agent)
      agent.cancel({ kind: 'user' })
      if (beforeDispose !== undefined) await beforeDispose(agent)
    }
    this.disposeMemberDisposers(lower)
    const cleanup = this.#cleanups.get(lower)
    if (cleanup !== undefined) {
      this.#cleanups.delete(lower)
      await Promise.resolve(cleanup()).catch(() => undefined)
    }
    const sessionId = this.#byMember.get(lower)
    if (sessionId !== undefined) {
      this.endedTurns.delete(sessionId)
      this.#bySession.delete(sessionId)
      this.#byMember.delete(lower)
    }
  }

  async rollbackMember(
    ctx: Context,
    memberName: string,
    options?: {
      readonly extraSessionIds?: readonly (string | undefined)[] | undefined
      readonly onChildUnregistered?: ((sessionId: string) => void) | undefined
    },
  ): Promise<void> {
    const sessionIds = new Set<string>()
    const boundId = this.sessionIdOf(memberName)
    if (boundId !== undefined) sessionIds.add(boundId)
    for (const extraId of options?.extraSessionIds ?? []) {
      if (extraId !== undefined && extraId.length > 0) sessionIds.add(extraId)
    }
    for (const pendingId of this.#clearPending(memberName)) sessionIds.add(pendingId)
    await this.unbindAndStopMember(ctx, memberName).catch(() => undefined)
    this.releaseSubagentName(memberName)
    for (const sessionId of sessionIds) options?.onChildUnregistered?.(sessionId)
  }

  #drainSync(
    ctx?: Context,
    excludeSessionId?: SessionId,
    members?: readonly {
      readonly dsh_session_id?: string | undefined
      readonly conversation_id?: string | null | undefined
    }[],
    onChildUnregistered?: (sessionId: string) => void,
  ): Array<() => Promise<void> | void> {
    this.#disposed = true
    const childIds = new Set<SessionId>()
    for (const id of [...this.#bySession.keys(), ...this.#pending.keys()]) {
      if (id !== excludeSessionId) childIds.add(id)
    }
    for (const member of members ?? []) {
      const id = member.dsh_session_id ?? member.conversation_id
      if (id && id !== excludeSessionId) childIds.add(id as SessionId)
    }
    const agents = ctx !== undefined ? lookupOptionalService(ctx, 'agents') : undefined
    for (const sessionId of childIds) {
      const live = agents?.get(sessionId)
      if (live !== undefined) {
        this.#composed.delete(live)
        try {
          live.cancel({ kind: 'user' })
        } catch {
          continue
        }
      }
    }
    for (const disposers of this.#mDisposers.values()) drainDisposers(disposers)
    const cleanups = [...this.#cleanups.values()]
    drainDisposers(this.#disposers)
    for (const col of [
      this.endedTurns,
      this.#mDisposers,
      this.#cleanups,
      this.#pending,
      this.#byMember,
      this.#bySession,
      this.#alloc,
      this.#subNames,
    ]) {
      col.clear()
    }
    this.#composed = new WeakSet<Agent>()
    for (const sessionId of childIds) onChildUnregistered?.(sessionId)
    return cleanups
  }

  disposeAll(): void {
    for (const cleanup of this.#drainSync()) {
      void invokeCleanupSafe(cleanup)
    }
  }

  disposeAllAsync(
    ctx: Context,
    excludeSessionId: SessionId,
    members?: readonly {
      readonly dsh_session_id?: string | undefined
      readonly conversation_id?: string | null | undefined
    }[],
    onChildUnregistered?: (sessionId: string) => void,
    extraTasks: readonly Promise<unknown>[] = [],
  ): Promise<void> {
    const cleanups = this.#drainSync(ctx, excludeSessionId, members, onChildUnregistered)
    return Promise.allSettled([
      ...cleanups.map((cleanup) => invokeCleanupSafe(cleanup)),
      ...this.#spawning,
      ...extraTasks,
    ]).then(() => undefined)
  }
}
