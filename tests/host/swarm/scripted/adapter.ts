import {
  deriveForkSourceState,
  isMemberStarting,
  isNarratorMember,
  type ForkSourceState,
  type SwarmMemberRecord,
} from '@shared'
import type {
  CapturedForkCursor,
  CreateCoordinatorSpec,
  CreatedMemberBinding,
  CreateMemberSpec,
  ForkBoundaryResult,
  PreparedForkSnapshot,
  PreparedModelSwitch,
  SwarmAgentAdapter,
  SwarmModelCatalog,
  SwarmModelSelection,
  SwarmOrchestrator,
  SwarmTurnDelivery,
  SwitchModelOptions,
} from '@host/swarm'
import { createScenarioPolicy, type ScriptedScenarioPolicy } from './policies.ts'
import type {
  MutableConversationEntry,
  PolicyDecision,
  ScriptedConversationSnapshot,
  ScriptedMessage,
  ScriptedSwarmAdapterOptions,
} from './types.ts'

export class ScriptedSwarmAdapter implements SwarmAgentAdapter {
  private readonly swarmDir: string
  private readonly workspaceRoot: string
  private readonly models: readonly string[]
  private readonly scenarioPolicy: ScriptedScenarioPolicy | null
  private readonly scripted: boolean
  private readonly onDeliverTurnCb:
    ((member: SwarmMemberRecord, delivery: SwarmTurnDelivery) => Promise<void> | void) | undefined

  private readonly conversationsMap = new Map<string, MutableConversationEntry>()
  private readonly running = new Set<string>()
  private readonly queues = new Map<string, SwarmTurnDelivery[]>()
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>()

  private orchestrator: SwarmOrchestrator | null = null
  private seqCounter = 0
  private quotaReportedToModels = false

  constructor(options: ScriptedSwarmAdapterOptions) {
    this.swarmDir = options.swarmDir
    this.workspaceRoot = options.workspaceRoot
    this.models = options.models ?? ['mock-fast', 'mock-backup']
    this.scenarioPolicy =
      options.taskSpec !== undefined ? createScenarioPolicy(options.taskSpec) : null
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
    for (const [name, conv] of this.conversationsMap.entries()) {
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
    this.conversationsMap.set('coordinator', {
      id,
      memberName: 'coordinator',
      messages,
      mutableMessages: messages,
      turnEndOffsets: [],
      fork: null,
    })
    return { conversationId: id }
  }

  createMember(spec: CreateMemberSpec): CreatedMemberBinding {
    const id = this.nextConvId(spec.name)
    const messages: ScriptedMessage[] = []
    let forkMeta: ScriptedConversationSnapshot['fork'] = null
    if (spec.forkFrom !== null) {
      const source = this.conversationsMap.get(spec.forkFrom.name)
      if (source === undefined) {
        throw new Error(
          `cannot fork ${JSON.stringify(spec.forkFrom.name)}: no conversation to copy`,
        )
      }
      const snapshot = spec.forkFrom.snapshot
      const copiedMessages =
        snapshot !== undefined && Array.isArray(snapshot.payload)
          ? (snapshot.payload as readonly ScriptedMessage[])
          : snapshot !== undefined
            ? source.mutableMessages.slice(0, snapshot.endSeq)
            : source.mutableMessages
      for (const item of copiedMessages) {
        messages.push({ ...item })
      }
      forkMeta = {
        fromMember: spec.forkFrom.name,
        fromConversationId: spec.forkFrom.conversationId,
        atMessage: copiedMessages.length,
      }
      messages.push({
        role: 'system',
        content: spec.systemPrompt,
        meta: { kind: 'worker_section' },
      })
    } else {
      messages.push({ role: 'system', content: spec.systemPrompt, meta: { kind: 'system_prompt' } })
    }

    this.conversationsMap.set(spec.name, {
      id,
      memberName: spec.name,
      messages,
      mutableMessages: messages,
      turnEndOffsets: [],
      fork: forkMeta,
    })
    return { conversationId: id }
  }

  captureForkCursor(source: SwarmMemberRecord): ForkBoundaryResult<CapturedForkCursor> {
    if (isMemberStarting(source)) {
      return {
        ok: false,
        code: 'source_unavailable',
        reason: `cannot fork ${JSON.stringify(source.name)}: member is still starting and has no initialized session yet`,
      }
    }
    const conv = this.conversationsMap.get(source.name)
    const sourceSessionId = source.dsh_session_id ?? source.conversation_id ?? conv?.id ?? null
    if (sourceSessionId === null || sourceSessionId.length === 0) {
      return {
        ok: false,
        code: 'source_unavailable',
        reason: `cannot fork ${JSON.stringify(source.name)}: member has no initialized session yet`,
      }
    }
    const sourceState: ForkSourceState = deriveForkSourceState(source)
    if (sourceState !== 'active') {
      return {
        ok: true,
        value: {
          sourceName: source.name,
          sourceSessionId,
          exclusiveOffset: null,
          sourceState,
        },
      }
    }
    if (conv === undefined) {
      return {
        ok: false,
        code: 'source_unavailable',
        reason: `cannot fork ${JSON.stringify(source.name)}: no scripted conversation is available`,
      }
    }
    return {
      ok: true,
      value: {
        sourceName: source.name,
        sourceSessionId,
        exclusiveOffset: conv.mutableMessages.length,
        sourceState: 'active',
      },
    }
  }

  prepareForkSnapshot(cursor: CapturedForkCursor): ForkBoundaryResult<PreparedForkSnapshot> {
    if (cursor.sourceState === 'active' && cursor.exclusiveOffset === null) {
      return {
        ok: false,
        code: 'source_unavailable',
        reason: `cannot fork ${JSON.stringify(cursor.sourceName)}: active source has no fork cursor offset`,
      }
    }
    const conv = this.conversationsMap.get(cursor.sourceName)
    if (conv === undefined) {
      return {
        ok: false,
        code: 'source_unavailable',
        reason: `cannot fork ${JSON.stringify(cursor.sourceName)}: no scripted conversation is available`,
      }
    }
    let latestEndOffset: number | null = null
    for (const offset of conv.turnEndOffsets) {
      if (cursor.exclusiveOffset === null || offset <= cursor.exclusiveOffset) {
        latestEndOffset = offset
      }
    }
    if (latestEndOffset === null) {
      return {
        ok: false,
        code: 'no_ended_turn',
        reason: `cannot fork ${JSON.stringify(cursor.sourceName)}: no turn has ended yet; ${cursor.sourceState === 'active' ? 'wait for a turn to end or ' : ''}issue a fresh cold-start request with a complete brief`,
      }
    }
    const payload = Object.freeze(
      conv.mutableMessages.slice(0, latestEndOffset).map((m) => ({ ...m })),
    )
    return {
      ok: true,
      value: {
        sourceName: cursor.sourceName,
        sourceSessionId: cursor.sourceSessionId,
        endSeq: latestEndOffset,
        sourceState: cursor.sourceState,
        payload,
      },
    }
  }

  appendMetadata(memberName: string, message: ScriptedMessage): void {
    const conv = this.conversationsMap.get(memberName)
    if (conv === undefined) {
      throw new Error(`no scripted conversation for ${JSON.stringify(memberName)}`)
    }
    conv.mutableMessages.push({ ...message })
  }

  beginOpenTurn(memberName: string, message: ScriptedMessage): void {
    const conv = this.conversationsMap.get(memberName)
    if (conv === undefined) {
      throw new Error(`no scripted conversation for ${JSON.stringify(memberName)}`)
    }
    conv.mutableMessages.push({ ...message })
  }

  recordCompletedTurn(memberName: string, messages: readonly ScriptedMessage[] = []): void {
    const conv = this.conversationsMap.get(memberName)
    if (conv === undefined) {
      throw new Error(`no scripted conversation for ${JSON.stringify(memberName)}`)
    }
    const items =
      messages.length > 0
        ? messages
        : [
            { role: 'user' as const, content: 'turn input' },
            { role: 'assistant' as const, content: 'turn output' },
          ]
    for (const item of items) {
      conv.mutableMessages.push({ ...item })
    }
    conv.turnEndOffsets.push(conv.mutableMessages.length)
  }

  async deliverTurn(member: SwarmMemberRecord, delivery: SwarmTurnDelivery): Promise<void> {
    if (this.onDeliverTurnCb !== undefined) {
      await this.onDeliverTurnCb(member, delivery)
    }
    if (!this.scripted || this.orchestrator === null) {
      const conv = this.conversationsMap.get(member.name)
      if (conv !== undefined) {
        conv.mutableMessages.push({
          role: 'user',
          content: delivery.text,
          meta: { kind: delivery.kind, reason: delivery.reason },
        })
      }
      return
    }
    setImmediate(() => {
      void this.runTurn(member.name, delivery)
    })
  }

  injectNotice(
    member: SwarmMemberRecord,
    notice: string,
    options?: { readonly summary?: string; readonly reason?: string },
  ): void {
    const conv = this.conversationsMap.get(member.name)
    if (conv !== undefined) {
      conv.mutableMessages.push({
        role: 'system',
        content: notice,
        meta: { kind: options?.reason ?? 'notice' },
      })
    }
  }

  prepareModelSwitch(
    member: SwarmMemberRecord,
    _selection: SwarmModelSelection,
    notice: string,
    options?: SwitchModelOptions,
  ): PreparedModelSwitch {
    return {
      select: () => undefined,
      notify: () => {
        const conv = this.conversationsMap.get(member.name)
        if (conv !== undefined) {
          conv.mutableMessages.push({
            role: 'system',
            content: notice,
            meta: { kind: 'model_switch', isSelf: options?.isSelf === true },
          })
        }
        if (this.scripted && this.orchestrator !== null && options?.isSelf !== true) {
          const delivery: SwarmTurnDelivery = {
            kind: 'wake',
            reason: 'model_switch',
            text: notice,
            messages: [],
            triggerSeq: null,
            seqs: [],
          }
          setImmediate(() => {
            void this.runTurn(member.name, delivery)
          })
        }
      },
    }
  }

  stopMember(member: SwarmMemberRecord): void {
    this.queues.delete(member.name.toLowerCase())
  }

  cleanupFailedMember(memberName: string): void {
    const lower = memberName.toLowerCase()
    this.stopMonitorTimer(lower)
    this.queues.delete(lower)
    this.conversationsMap.delete(lower)
  }

  currentModel(member: SwarmMemberRecord): SwarmModelSelection {
    return { provider: 'mock', model: member.model }
  }

  listModels(): SwarmModelCatalog {
    return {
      models: this.models.map((id, index) => ({
        provider: 'mock',
        id,
        display_name: id,
        quota_remaining: index === 0 && this.quotaReportedToModels ? 0 : 92,
        quota_resets: 'on the user plan cycle',
      })),
    }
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

    const conv = this.conversationsMap.get(initialMember.name)
    if (conv !== undefined) {
      conv.mutableMessages.push({
        role: 'user',
        content: delivery.text,
        meta: { kind: delivery.kind, reason: delivery.reason },
      })
    }

    try {
      if (this.scenarioPolicy?.shouldFailQuotaOnce(initialMember.name) === true) {
        this.quotaReportedToModels = true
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
        if (orchestrator.board.finished && !isNarratorMember(current)) {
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
          if (call.name === 'swarm_wait') {
            const waitResult = await orchestrator.executeTool(current.name, 'swarm_wait', call.args)
            conv?.mutableMessages.push({
              role: 'tool',
              content: JSON.stringify(waitResult),
              meta: { name: call.name },
            })
            if (waitResult.parked) {
              parked = true
              break
            }
          } else {
            const result = await orchestrator.executeTool(current.name, call.name, call.args)
            conv?.mutableMessages.push({
              role: 'tool',
              content: JSON.stringify(result),
              meta: { name: call.name },
            })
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
      if (conv !== undefined) {
        conv.turnEndOffsets.push(conv.mutableMessages.length)
      }
      await orchestrator.handleTurnError(initialMember.name, error)
      return
    }

    if (conv !== undefined) {
      conv.turnEndOffsets.push(conv.mutableMessages.length)
    }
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
    if (this.scenarioPolicy === null) return null
    return this.scenarioPolicy.decide({
      orchestrator,
      conversationsMap: this.conversationsMap,
      member,
      delivery,
      step,
    })
  }

  private nextConvId(name: string): string {
    this.seqCounter += 1
    return `conv-${name}-${String(this.seqCounter)}-${this.workspaceRoot.length.toString()}-${this.swarmDir.length.toString()}`
  }
}
