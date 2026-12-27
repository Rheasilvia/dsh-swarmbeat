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

export class DshSessionRegistry {
  readonly #byMember = new Map<string, SessionId>()
  readonly #bySession = new Map<SessionId, string>()
  readonly #alloc = new Set<string>()
  readonly #subNames = new Map<string, string>()
  readonly #pending = new Map<SessionId, PendingMemberSetup>()
  #composed = new WeakSet<Agent>()
  readonly #cleanups = new Map<string, () => Promise<void> | void>()
  readonly #mDisposers = new Map<string, Array<() => void>>()
  readonly #timers = new Map<string, ReturnType<typeof setInterval>>()
  readonly #disposers: Array<() => void> = []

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
    this.#cleanups.set(memberName.toLowerCase(), cleanup)
  }

  registerMemberDisposer(memberName: string, ...disposers: ReadonlyArray<() => void>): void {
    const lower = memberName.toLowerCase()
    const existing = this.#mDisposers.get(lower) ?? []
    existing.push(...disposers)
    this.#mDisposers.set(lower, existing)
  }

  registerDisposer(...disposers: ReadonlyArray<() => void>): void {
    this.#disposers.push(...disposers)
  }

  resolveAgentByName(ctx: Context, memberName: string | null | undefined): Agent | null {
    const sessionId = this.sessionIdOf(memberName)
    return sessionId !== undefined
      ? (lookupOptionalService(ctx, 'agents')?.get(sessionId) ?? null)
      : null
  }

  startMonitorTimer(name: string, intervalMs: number, onTick: () => void): void {
    const lower = name.toLowerCase()
    if (this.#timers.has(lower)) return
    const timer = setInterval(onTick, intervalMs)
    timer.unref?.()
    this.#timers.set(lower, timer)
  }

  stopMonitorTimer(name: string): void {
    const lower = name.toLowerCase()
    const timer = this.#timers.get(lower)
    if (timer !== undefined) {
      clearInterval(timer)
      this.#timers.delete(lower)
    }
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
    this.stopMonitorTimer(lower)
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

  disposeAll(): void {
    for (const timer of this.#timers.values()) clearInterval(timer)
    for (const disposers of this.#mDisposers.values()) drainDisposers(disposers)
    for (const cleanup of this.#cleanups.values())
      void Promise.resolve(cleanup()).catch(() => undefined)
    drainDisposers(this.#disposers)
    for (const col of [
      this.#timers,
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
  }
}
