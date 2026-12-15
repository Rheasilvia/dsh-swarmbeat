import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { CreateMemberSpec } from '@host/swarm'
import { lookupOptionalService } from '../dsh-compat.ts'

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
  readonly viaStartActivation: boolean
}

export class DshSessionRegistry {
  private readonly memberToSession = new Map<string, SessionId>()
  private readonly sessionToMember = new Map<SessionId, string>()
  private readonly allocatedSubagentNames = new Set<string>()
  private readonly memberToSubagentName = new Map<string, string>()
  private readonly pendingSetups = new Map<SessionId, PendingMemberSetup>()
  private readonly initialDelivered = new Set<string>()
  private composedAgents = new WeakSet<Agent>()
  private readonly childCleanups = new Map<string, () => Promise<void> | void>()
  private readonly memberDisposers = new Map<string, Array<() => void>>()
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>()
  private readonly disposers: Array<() => void> = []

  allocateSubagentName(swarmName: string): string {
    const normalized = normalizeDshSubagentName(swarmName, this.allocatedSubagentNames)
    this.allocatedSubagentNames.add(normalized)
    this.memberToSubagentName.set(swarmName.toLowerCase(), normalized)
    return normalized
  }

  releaseSubagentName(memberName: string): void {
    const lower = memberName.toLowerCase()
    const mapped = this.memberToSubagentName.get(lower)
    if (mapped !== undefined) {
      this.allocatedSubagentNames.delete(mapped)
      this.memberToSubagentName.delete(lower)
    }
  }

  setPendingSetup(childId: SessionId, setup: PendingMemberSetup): void {
    this.pendingSetups.set(childId, setup)
  }

  consumePendingSetup(childId: SessionId): PendingMemberSetup | undefined {
    const setup = this.pendingSetups.get(childId)
    if (setup !== undefined) {
      this.pendingSetups.delete(childId)
    }
    return setup
  }

  private clearPendingSetupsForMember(memberName: string): readonly SessionId[] {
    const lower = memberName.toLowerCase()
    const cleared: SessionId[] = []
    for (const [childId, setup] of this.pendingSetups.entries()) {
      if (setup.spec.name.toLowerCase() === lower) {
        this.pendingSetups.delete(childId)
        cleared.push(childId)
      }
    }
    return cleared
  }

  bindMemberSession(memberName: string, sessionId: SessionId): void {
    const lower = memberName.toLowerCase()
    this.memberToSession.set(lower, sessionId)
    this.sessionToMember.set(sessionId, lower)
  }

  sessionIdOf(memberName: string | null | undefined): SessionId | undefined {
    if (memberName === null || memberName === undefined) return undefined
    return this.memberToSession.get(memberName.toLowerCase())
  }

  markInitialDelivered(memberName: string): void {
    this.initialDelivered.add(memberName.toLowerCase())
  }

  consumeInitialDelivered(memberName: string): boolean {
    return this.initialDelivered.delete(memberName.toLowerCase())
  }

  hasComposed(agent: Agent): boolean {
    return this.composedAgents.has(agent)
  }

  markComposed(agent: Agent): void {
    this.composedAgents.add(agent)
  }

  registerChildCleanup(memberName: string, cleanup: () => Promise<void> | void): void {
    this.childCleanups.set(memberName.toLowerCase(), cleanup)
  }

  registerMemberDisposer(memberName: string, ...disposers: ReadonlyArray<() => void>): void {
    const lower = memberName.toLowerCase()
    const existing = this.memberDisposers.get(lower) ?? []
    existing.push(...disposers)
    this.memberDisposers.set(lower, existing)
  }

  registerDisposer(...disposers: ReadonlyArray<() => void>): void {
    this.disposers.push(...disposers)
  }

  resolveAgentByName(ctx: Context, memberName: string | null | undefined): Agent | null {
    const sessionId = this.sessionIdOf(memberName)
    if (sessionId === undefined) return null
    const agents = lookupOptionalService(ctx, 'agents')
    if (agents === undefined) return null
    return agents.get(sessionId) ?? null
  }

  startMonitorTimer(name: string, intervalMs: number, onTick: () => void): void {
    const lower = name.toLowerCase()
    if (this.timers.has(lower)) return
    const timer = setInterval(onTick, intervalMs)
    if (typeof timer.unref === 'function') timer.unref()
    this.timers.set(lower, timer)
  }

  stopMonitorTimer(name: string): void {
    const lower = name.toLowerCase()
    const timer = this.timers.get(lower)
    if (timer !== undefined) {
      clearInterval(timer)
      this.timers.delete(lower)
    }
  }

  disposeMemberDisposers(memberName: string): void {
    const lower = memberName.toLowerCase()
    const disposers = this.memberDisposers.get(lower)
    if (disposers === undefined) return
    this.memberDisposers.delete(lower)
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch {
        continue
      }
    }
  }

  async unbindAndStopMember(
    ctx: Context,
    memberName: string,
    beforeDispose?: (agent: Agent) => Promise<void>,
  ): Promise<void> {
    const lower = memberName.toLowerCase()
    this.stopMonitorTimer(lower)
    this.clearPendingSetupsForMember(lower)
    const agent = this.resolveAgentByName(ctx, lower)
    if (agent !== null) {
      this.composedAgents.delete(agent)
      agent.cancel({ kind: 'user' })
      if (beforeDispose !== undefined) await beforeDispose(agent)
    }
    this.disposeMemberDisposers(lower)
    const cleanup = this.childCleanups.get(lower)
    if (cleanup !== undefined) {
      this.childCleanups.delete(lower)
      await Promise.resolve(cleanup()).catch(() => undefined)
    }
    const sessionId = this.memberToSession.get(lower)
    if (sessionId !== undefined) {
      this.sessionToMember.delete(sessionId)
      this.memberToSession.delete(lower)
    }
    this.initialDelivered.delete(lower)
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
    if (boundId !== undefined) {
      sessionIds.add(boundId)
    }
    for (const extraId of options?.extraSessionIds ?? []) {
      if (extraId !== undefined && extraId.length > 0) {
        sessionIds.add(extraId)
      }
    }
    for (const pendingId of this.clearPendingSetupsForMember(memberName)) {
      sessionIds.add(pendingId)
    }
    await this.unbindAndStopMember(ctx, memberName).catch(() => undefined)
    this.releaseSubagentName(memberName)
    for (const sessionId of sessionIds) {
      options?.onChildUnregistered?.(sessionId)
    }
  }

  disposeAll(): void {
    for (const timer of this.timers.values()) {
      clearInterval(timer)
    }
    this.timers.clear()
    for (const disposers of this.memberDisposers.values()) {
      for (const dispose of disposers.splice(0)) {
        try {
          dispose()
        } catch {
          continue
        }
      }
    }
    this.memberDisposers.clear()
    for (const cleanup of this.childCleanups.values()) {
      void Promise.resolve(cleanup()).catch(() => undefined)
    }
    this.childCleanups.clear()
    for (const dispose of this.disposers.splice(0)) {
      try {
        dispose()
      } catch {
        continue
      }
    }
    this.pendingSetups.clear()
    this.memberToSession.clear()
    this.sessionToMember.clear()
    this.allocatedSubagentNames.clear()
    this.memberToSubagentName.clear()
    this.initialDelivered.clear()
    this.composedAgents = new WeakSet<Agent>()
  }
}
