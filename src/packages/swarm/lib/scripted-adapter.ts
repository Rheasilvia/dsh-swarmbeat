import {
  isMonitorName,
  isNarratorName,
  type SwarmMemberRecord,
  type SwarmModelDescriptor,
} from '#protocol'
import type {
  CreateCoordinatorSpec,
  CreatedMemberBinding,
  CreateMemberSpec,
  SwarmAgentAdapter,
  SwarmTurnDelivery,
} from './adapter.ts'
import type { SwarmOrchestrator } from './orchestrator.ts'
import { decideMonitorTurn, decideNarratorTurn } from './scripted-auxiliary-policy.ts'
import { decideCoordinatorTurn } from './scripted-coordinator-policy.ts'
import type {
  PolicyDecision,
  ScenarioSpec,
  ScriptedConversationSnapshot,
  ScriptedMessage,
  ScriptedSimulationState,
  ScriptedSwarmAdapterOptions,
} from './scripted-types.ts'
import { decideWorkerTurn } from './scripted-worker-policy.ts'

export class ScriptedSwarmAdapter implements SwarmAgentAdapter {
  private readonly swarmDir: string
  private readonly workspaceRoot: string
  private readonly models: readonly string[]
  private readonly taskSpec: ScenarioSpec | undefined
  private readonly scripted: boolean
  private readonly onDeliverTurnCb:
    ((member: SwarmMemberRecord, delivery: SwarmTurnDelivery) => Promise<void> | void) | undefined

  private readonly state: ScriptedSimulationState = {
    conversationsMap: new Map(),
    simState: new Map(),
    coordinatorReadOnce: false,
    resumeHandled: false,
    forkProbeAdded: false,
    monitorAlerted: false,
    verifierResult: null,
  }
  private readonly running = new Set<string>()
  private readonly queues = new Map<string, SwarmTurnDelivery[]>()
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>()

  private orchestrator: SwarmOrchestrator | null = null
  private seqCounter = 0
  private quotaFailedOnce = false

  constructor(options: ScriptedSwarmAdapterOptions) {
    this.swarmDir = options.swarmDir
    this.workspaceRoot = options.workspaceRoot
    this.models = options.models ?? ['mock-fast', 'mock-backup']
    this.taskSpec = options.taskSpec
    this.scripted = options.scripted === true
    this.onDeliverTurnCb = options.onDeliverTurn
  }

  attachOrchestrator(orchestrator: SwarmOrchestrator): void {
    this.orchestrator = orchestrator
  }

  hasRunningTurns(): boolean {
    return this.running.size > 0
  }

  getConversationsSnapshot(): Readonly<Record<string, ScriptedConversationSnapshot>> {
    const out: Record<string, ScriptedConversationSnapshot> = {}
    for (const [name, conv] of this.state.conversationsMap.entries()) {
      out[name] = {
        id: conv.id,
        memberName: conv.memberName,
        messages: [...conv.mutableMessages],
        fork: conv.fork,
      }
    }
    return out
  }

  createCoordinator(spec: CreateCoordinatorSpec): CreatedMemberBinding {
    const id = this.nextConvId('coordinator')
    const messages: ScriptedMessage[] = [{ role: 'system', content: spec.systemPrompt }]
    this.state.conversationsMap.set('coordinator', {
      id,
      memberName: 'coordinator',
      messages,
      mutableMessages: messages,
      fork: null,
    })
    return { conversationId: id }
  }

  createMember(spec: CreateMemberSpec): CreatedMemberBinding {
    const id = this.nextConvId(spec.name)
    const messages: ScriptedMessage[] = []
    let forkMeta: ScriptedConversationSnapshot['fork'] = null
    if (spec.forkFrom !== null) {
      const source = this.state.conversationsMap.get(spec.forkFrom.name)
      if (source === undefined) {
        throw new Error(
          `cannot fork ${JSON.stringify(spec.forkFrom.name)}: no conversation to copy`,
        )
      }
      for (const item of source.mutableMessages) {
        messages.push({ ...item })
      }
      forkMeta = {
        fromMember: spec.forkFrom.name,
        fromConversationId: spec.forkFrom.conversationId,
        atMessage: source.mutableMessages.length,
      }
      messages.push({
        role: 'system',
        content: spec.forkFrom.forkNotice,
        meta: { kind: 'fork_notice' },
      })
      messages.push({
        role: 'user',
        content: spec.forkFrom.forkPreamble,
        meta: { kind: 'fork_preamble' },
      })
      messages.push({
        role: 'system',
        content: spec.systemPrompt,
        meta: { kind: 'worker_section' },
      })
    } else {
      messages.push({ role: 'system', content: spec.systemPrompt, meta: { kind: 'system_prompt' } })
    }

    this.state.conversationsMap.set(spec.name, {
      id,
      memberName: spec.name,
      messages,
      mutableMessages: messages,
      fork: forkMeta,
    })
    return { conversationId: id }
  }

  async deliverTurn(member: SwarmMemberRecord, delivery: SwarmTurnDelivery): Promise<void> {
    if (this.onDeliverTurnCb !== undefined) {
      await this.onDeliverTurnCb(member, delivery)
    }
    if (!this.scripted || this.orchestrator === null) return
    await this.runTurn(member.name, delivery)
  }

  switchModel(member: SwarmMemberRecord, _model: string, notice: string): void {
    const conv = this.state.conversationsMap.get(member.name)
    if (conv !== undefined) {
      conv.mutableMessages.push({
        role: 'system',
        content: notice,
        meta: { kind: 'model_switch' },
      })
    }
  }

  stopMember(_member: SwarmMemberRecord): void {}

  listModels(): readonly SwarmModelDescriptor[] {
    return this.models.map((id, index) => ({
      id,
      display_name: id,
      quota_remaining: index === 0 && this.quotaFailedOnce ? 0 : 92,
      quota_resets: 'on the user plan cycle',
    }))
  }

  startMonitorTimer(name: string, intervalMs: number, onTick: () => void): void {
    if (this.timers.has(name)) return
    const timer = setInterval(onTick, intervalMs)
    if (typeof timer.unref === 'function') timer.unref()
    this.timers.set(name, timer)
  }

  stopMonitorTimer(name: string): void {
    const timer = this.timers.get(name)
    if (timer !== undefined) clearInterval(timer)
    this.timers.delete(name)
  }

  async runTurn(name: string, delivery: SwarmTurnDelivery): Promise<void> {
    const orchestrator = this.orchestrator
    if (orchestrator === null || orchestrator.isClosed()) return
    const existing = orchestrator.board.member(name)
    if (existing === null || existing.killed) return
    if (this.running.has(name)) {
      const q = this.queues.get(name) ?? []
      q.push(delivery)
      this.queues.set(name, q)
      return
    }
    this.running.add(name)
    try {
      await this.executeTurnLoop(orchestrator, existing, delivery)
    } finally {
      this.running.delete(name)
      const q = this.queues.get(name)
      if (q !== undefined && q.length > 0) {
        const next = q.shift()
        if (next !== undefined) {
          queueMicrotask(() => {
            void this.runTurn(name, next)
          })
        }
      }
    }
  }

  private async executeTurnLoop(
    orchestrator: SwarmOrchestrator,
    initialMember: SwarmMemberRecord,
    delivery: SwarmTurnDelivery,
  ): Promise<void> {
    const started = orchestrator.onTurnStart(initialMember.name)
    if (started === null) return

    const conv = this.state.conversationsMap.get(initialMember.name)
    if (conv !== undefined) {
      conv.mutableMessages.push({ role: 'user', content: delivery.text })
    }

    let parkedAtEnd = false
    try {
      if (this.isQuotaFailurePending(initialMember.name)) {
        const quotaError = Object.assign(
          new Error(
            `RESOURCE_EXHAUSTED: ${initialMember.name} has no quota left on ${started.model}`,
          ),
          { code: 'quota', status: 429 },
        )
        throw quotaError
      }

      for (let step = 0; step < 12; step += 1) {
        const current = orchestrator.board.member(initialMember.name)
        if (current === null || current.killed || current.finished) {
          break
        }
        if (orchestrator.board.finished && !isNarratorName(current.name)) {
          break
        }
        const decision = this.decide(orchestrator, current, delivery, step)
        if (decision === null) break
        if (decision.text.length > 0 && conv !== undefined) {
          conv.mutableMessages.push({ role: 'assistant', content: decision.text })
        }
        if (decision.calls.length === 0) break

        let parked = false
        let finishedNow = false
        for (const call of decision.calls) {
          const result = await orchestrator.executeTool(current.name, call.name, call.args)
          conv?.mutableMessages.push({
            role: 'tool',
            content: JSON.stringify(result),
            meta: { name: call.name },
          })
          if (call.name === 'swarm_wait' && result['parked'] === true) {
            parked = true
            parkedAtEnd = true
            break
          }
          if (orchestrator.board.finished) {
            finishedNow = true
            break
          }
        }
        if (parked || finishedNow) break
        if (decision.done) break
      }
    } catch (error) {
      await orchestrator.handleTurnError(initialMember.name, error)
      return
    }

    if (parkedAtEnd) return
    const latest = orchestrator.board.member(initialMember.name)
    if (latest === null || latest.killed || latest.finished || orchestrator.board.finished) return
    await orchestrator.settleAfterTurn(latest.name, { finished: latest.finished })
  }

  private decide(
    orchestrator: SwarmOrchestrator,
    member: SwarmMemberRecord,
    delivery: SwarmTurnDelivery,
    step: number,
  ): PolicyDecision | null {
    const spec = this.taskSpec
    if (spec === undefined) return null
    if (member.role === 'coordinator') {
      return decideCoordinatorTurn(orchestrator, this.state, spec, member, delivery, step)
    }
    if (isMonitorName(member.name)) {
      return decideMonitorTurn(orchestrator, this.state, member, delivery, step)
    }
    if (isNarratorName(member.name)) {
      return decideNarratorTurn(orchestrator, spec, member, step)
    }
    return decideWorkerTurn(orchestrator, this.state, spec, member, delivery, step)
  }

  private isQuotaFailurePending(name: string): boolean {
    if (this.taskSpec?.mode !== 'quota' || this.quotaFailedOnce) return false
    const target =
      this.taskSpec.quotaTarget ??
      this.taskSpec.slices.find((s) => s.quotaFailOnce === true)?.name ??
      this.taskSpec.slices[0]?.name
    if (target === undefined || name !== target) return false
    this.quotaFailedOnce = true
    return true
  }

  private nextConvId(name: string): string {
    this.seqCounter += 1
    return `conv-${name}-${String(this.seqCounter)}-${this.workspaceRoot.length.toString()}-${this.swarmDir.length.toString()}`
  }
}
