import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { BoardSnapshot } from '../../board/index.ts'
import {
  isMonitorName,
  isNarratorName,
  type BoardPostRecord,
  type SwarmMemberRecord,
  type SwarmModelDescriptor,
  type SwarmWorkspaceMode,
} from '../../protocol/index.ts'
import type {
  CreateCoordinatorSpec,
  CreatedMemberBinding,
  CreateMemberSpec,
  SwarmAgentAdapter,
  SwarmTurnDelivery,
} from './adapter.ts'
import { SwarmOrchestrator } from './orchestrator.ts'

export interface ScriptedMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool'
  readonly content: string
  readonly meta?: Readonly<Record<string, unknown>>
}

export interface ScriptedConversationSnapshot {
  readonly id: string
  readonly memberName: string
  readonly messages: readonly ScriptedMessage[]
  readonly fork: {
    readonly fromMember: string
    readonly fromConversationId: string | null
    readonly atMessage: number
  } | null
}

export interface ScenarioSliceSpec {
  readonly name: string
  readonly label?: string
  readonly brief: string
  readonly workspace?: SwarmWorkspaceMode
  readonly files?: string
  readonly check?: string
  readonly fork?: string
  readonly model?: string
  readonly quotaFailOnce?: boolean
  readonly seedFactText?: string
}

export interface ScenarioForkProbe {
  readonly source: string
}

export interface ScenarioSpec {
  readonly mode: 'default' | 'fork' | 'quota' | 'stall'
  readonly title: string
  readonly goal: string
  readonly summary?: string
  readonly verifier?: boolean
  readonly narrator?: boolean
  readonly monitor?: boolean
  readonly quotaTarget?: string
  readonly forkProbe?: ScenarioForkProbe
  readonly slices: readonly ScenarioSliceSpec[]
}

interface PolicyToolCall {
  readonly name: 'swarm' | 'post_message' | 'read_board' | 'swarm_wait'
  readonly args: Readonly<Record<string, unknown>>
}

interface PolicyDecision {
  readonly text: string
  readonly calls: readonly PolicyToolCall[]
  readonly done: boolean
}

export interface ScriptedSwarmAdapterOptions {
  readonly swarmDir: string
  readonly workspaceRoot: string
  readonly models?: readonly string[]
  readonly taskSpec?: ScenarioSpec
  readonly scripted?: boolean
  readonly onDeliverTurn?: (
    member: SwarmMemberRecord,
    delivery: SwarmTurnDelivery,
  ) => Promise<void> | void
}

export interface RunScriptedScenarioOptions {
  readonly dir: string
  readonly workspaceRoot: string
  readonly swarmId: string
  readonly monitorIntervalMs?: number
  readonly timeoutMs?: number
  readonly spec: ScenarioSpec
}

export interface RunScriptedScenarioResult {
  readonly finished: boolean
  readonly snapshot: BoardSnapshot
  readonly messages: readonly BoardPostRecord[]
  readonly conversations: Readonly<Record<string, ScriptedConversationSnapshot>>
}

export class ScriptedSwarmAdapter implements SwarmAgentAdapter {
  private readonly swarmDir: string
  private readonly workspaceRoot: string
  private readonly models: readonly string[]
  private readonly taskSpec: ScenarioSpec | undefined
  private readonly scripted: boolean
  private readonly onDeliverTurnCb:
    ((member: SwarmMemberRecord, delivery: SwarmTurnDelivery) => Promise<void> | void) | undefined

  private readonly conversationsMap = new Map<
    string,
    ScriptedConversationSnapshot & { mutableMessages: ScriptedMessage[] }
  >()
  private readonly running = new Set<string>()
  private readonly queues = new Map<string, SwarmTurnDelivery[]>()
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>()
  private readonly simState = new Map<string, { checkpointed?: boolean }>()

  private orchestrator: SwarmOrchestrator | null = null
  private seqCounter = 0
  private quotaFailedOnce = false
  private coordinatorReadOnce = false
  private resumeHandled = false
  private forkProbeAdded = false
  private monitorAlerted = false
  private verifierResult: { readonly ok: boolean; readonly detail: string } | null = null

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
    this.conversationsMap.set('coordinator', {
      id,
      memberName: 'coordinator',
      messages: [{ role: 'system', content: spec.systemPrompt }],
      mutableMessages: [{ role: 'system', content: spec.systemPrompt }],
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

    this.conversationsMap.set(spec.name, {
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
    const conv = this.conversationsMap.get(member.name)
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

    const conv = this.conversationsMap.get(initialMember.name)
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
      return this.decideCoordinator(orchestrator, spec, member, delivery, step)
    }
    if (isMonitorName(member.name)) {
      return this.decideMonitor(orchestrator, member, delivery, step)
    }
    if (isNarratorName(member.name)) {
      return this.decideNarrator(orchestrator, spec, member, step)
    }
    return this.decideWorker(orchestrator, spec, member, delivery, step)
  }

  private decideCoordinator(
    orchestrator: SwarmOrchestrator,
    spec: ScenarioSpec,
    member: SwarmMemberRecord,
    delivery: SwarmTurnDelivery,
    step: number,
  ): PolicyDecision {
    if (orchestrator.board.finished) return { text: '', calls: [], done: true }
    if (delivery.kind === 'user') {
      if (step > 0) return { text: '', calls: [], done: true }
      const calls: PolicyToolCall[] = [
        { name: 'swarm', args: { action: 'title', title: spec.title } },
      ]
      for (const slice of spec.slices) {
        calls.push({
          name: 'swarm',
          args: {
            action: 'add',
            name: slice.name,
            brief: slice.brief,
            workspace: slice.workspace ?? 'inherit',
            ...(slice.fork !== undefined ? { fork: slice.fork } : {}),
            ...(slice.model !== undefined ? { model: slice.model } : {}),
          },
        })
      }
      if (spec.narrator === true) {
        calls.push({
          name: 'swarm',
          args: {
            action: 'add',
            name: 'narrator',
            brief:
              'You are this swarm narrator. Never call post_message. Read the board and keep the Overview current.',
          },
        })
      }
      if (spec.monitor === true) {
        calls.push({
          name: 'swarm',
          args: {
            action: 'add',
            name: 'monitor',
            brief: 'You are this swarm stall monitor. Post only to break a stall.',
          },
        })
      }
      return {
        text: `Starting swarm "${spec.title}" with ${String(spec.slices.length)} task workers.`,
        calls,
        done: true,
      }
    }

    if (step === 0) {
      const since = this.coordinatorReadOnce ? member.last_read_seq : 0
      return {
        text: '',
        calls: [{ name: 'read_board', args: { since, limit: 200 } }],
        done: false,
      }
    }
    this.coordinatorReadOnce = true

    const status = orchestrator.board.status()
    const paused = status.members.filter((m) => m.role === 'worker' && m.paused)
    if (paused.length > 0 && !this.resumeHandled) {
      this.resumeHandled = true
      return {
        text: '',
        calls: paused.map((m) => ({
          name: 'swarm',
          args: { action: 'model', name: m.name, model: 'mock-backup' },
        })),
        done: false,
      }
    }

    if (spec.forkProbe !== undefined) {
      const source = spec.forkProbe.source
      if (!this.forkProbeAdded && doneMessage(orchestrator, source)) {
        this.forkProbeAdded = true
        return {
          text: '',
          calls: [
            {
              name: 'swarm',
              args: {
                action: 'add',
                name: 'forkling',
                fork: source,
                brief:
                  'Using the context you inherited, report the authentication header field name and the retry budget. Post @coordinator [done] with both values.',
              },
            },
            {
              name: 'swarm',
              args: {
                action: 'add',
                name: 'cold',
                brief:
                  'Report the authentication header field name and the retry budget. Post @coordinator [done] with both values, or say plainly that you do not have them.',
              },
            },
          ],
          done: false,
        }
      }
      if (doneMessage(orchestrator, 'forkling') && doneMessage(orchestrator, 'cold')) {
        const forkedPost = donePost(orchestrator, 'forkling')
        const coldPost = donePost(orchestrator, 'cold')
        return {
          text: '',
          calls: [
            {
              name: 'post_message',
              args: {
                text: `[done] Fork probe complete. Forked worker reported (#${String(forkedPost?.seq ?? '?')}); fresh worker lacked context (#${String(coldPost?.seq ?? '?')}).`,
              },
            },
          ],
          done: false,
        }
      }
      return { text: '', calls: [], done: false }
    }

    if (spec.mode === 'stall') {
      const stuck = orchestrator.board.member('stuck')
      const nudged = orchestrator.board
        .posts()
        .some(
          (m) =>
            m.agent === 'coordinator' && /@stuck/.test(m.text) && /status|continue/i.test(m.text),
        )
      if (
        stuck !== null &&
        stuck.status === 'waiting' &&
        !doneMessage(orchestrator, 'stuck') &&
        !nudged
      ) {
        return {
          text: '',
          calls: [
            {
              name: 'post_message',
              args: {
                text: '@stuck [nudge] please continue your assignment and post @coordinator [done].',
              },
            },
          ],
          done: false,
        }
      }
      if (doneMessage(orchestrator, 'stuck')) {
        return {
          text: '',
          calls: [
            {
              name: 'post_message',
              args: { text: '[done] Stall drill resolved by monitor and coordinator.' },
            },
          ],
          done: false,
        }
      }
      return { text: '', calls: [], done: false }
    }

    const allSlicesDone = spec.slices.every((slice) => doneMessage(orchestrator, slice.name))
    if (!allSlicesDone) {
      return { text: '', calls: [], done: false }
    }

    if (spec.verifier === true && orchestrator.board.member('verifier') === null) {
      return {
        text: '',
        calls: [
          {
            name: 'swarm',
            args: {
              action: 'add',
              name: 'verifier',
              brief: 'Verify the completed slices end to end. Post @coordinator [done] verified.',
            },
          },
        ],
        done: false,
      }
    }
    if (spec.verifier === true && !doneMessage(orchestrator, 'verifier')) {
      return { text: '', calls: [], done: false }
    }

    const verifiedSuffix =
      spec.verifier === true
        ? ` Verification posted at #${String(donePost(orchestrator, 'verifier')?.seq ?? '?')}.`
        : ''
    return {
      text: '',
      calls: [
        {
          name: 'post_message',
          args: {
            text: `[done] ${spec.summary ?? 'Swarm complete.'}${verifiedSuffix} Completed slices: ${spec.slices.map((s) => s.name).join(', ')}.`,
          },
        },
      ],
      done: false,
    }
  }

  private decideWorker(
    orchestrator: SwarmOrchestrator,
    spec: ScenarioSpec,
    member: SwarmMemberRecord,
    delivery: SwarmTurnDelivery,
    step: number,
  ): PolicyDecision {
    if (spec.mode === 'stall' && member.name === 'stuck') {
      if (delivery.kind === 'assignment') {
        return {
          text: '',
          calls: [
            { name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } },
          ],
          done: false,
        }
      }
      if (step === 0) {
        return {
          text: '',
          calls: [{ name: 'read_board', args: { since: member.last_read_seq, limit: 50 } }],
          done: false,
        }
      }
      if (!doneMessage(orchestrator, member.name)) {
        return {
          text: '',
          calls: [
            {
              name: 'post_message',
              args: {
                text: '@coordinator [done] resumed after monitor stall alert; work finished.',
              },
            },
            { name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } },
          ],
          done: false,
        }
      }
      return {
        text: '',
        calls: [{ name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } }],
        done: false,
      }
    }

    if (member.name === 'verifier') {
      if (step === 0) {
        return {
          text: '',
          calls: [{ name: 'read_board', args: { since: 0, limit: 200 } }],
          done: false,
        }
      }
      if (this.verifierResult !== null) {
        return {
          text: '',
          calls: [
            { name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } },
          ],
          done: false,
        }
      }
      const missing = spec.slices
        .map((slice) => join(orchestrator.artifactDir, `${slice.name}.txt`))
        .filter((file) => !existsSync(file))
      this.verifierResult =
        missing.length === 0
          ? { ok: true, detail: `checked ${String(spec.slices.length)} slice artifacts.` }
          : { ok: false, detail: `missing ${missing.join(', ')}` }
      const text = this.verifierResult.ok
        ? `@coordinator [done] verified all ${String(spec.slices.length)} slices. ${this.verifierResult.detail}`
        : `@coordinator [checkpoint] defects found: ${this.verifierResult.detail}`
      return {
        text: '',
        calls: [
          { name: 'post_message', args: { text } },
          { name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } },
        ],
        done: false,
      }
    }

    if (spec.forkProbe !== undefined && (member.name === 'forkling' || member.name === 'cold')) {
      const facts = this.findInheritedFacts(member.name)
      const text =
        facts !== null
          ? `@coordinator [done] inherited context: header ${facts.header}; retry budget ${facts.retry}.`
          : '@coordinator [done] I do not have the authentication header field or the retry budget in my context.'
      return {
        text: '',
        calls: [
          { name: 'post_message', args: { text } },
          { name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } },
        ],
        done: false,
      }
    }

    const slice = spec.slices.find((s) => s.name === member.name)
    if (delivery.kind === 'assignment') {
      if (slice?.seedFactText !== undefined) {
        const conv = this.conversationsMap.get(member.name)
        conv?.mutableMessages.push({ role: 'assistant', content: slice.seedFactText })
        return {
          text: slice.seedFactText,
          calls: [
            {
              name: 'post_message',
              args: { text: '@coordinator [done] recorded auth spec in seed context.' },
            },
            { name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } },
          ],
          done: false,
        }
      }
      if (step === 0) {
        const artifact = this.recordWork(orchestrator, member, slice)
        const state = this.simState.get(member.name) ?? {}
        state.checkpointed = true
        this.simState.set(member.name, state)
        return {
          text: '',
          calls: [
            {
              name: 'post_message',
              args: {
                text: `[checkpoint] @${member.name} landed ${slice?.label ?? member.name}; artifact ${artifact}.`,
              },
            },
          ],
          done: false,
        }
      }
      const artifact = join(orchestrator.artifactDir, `${member.name}.txt`)
      return {
        text: '',
        calls: [
          {
            name: 'post_message',
            args: {
              text: `@coordinator [done] ${slice?.label ?? member.name} complete. Artifact: ${artifact}. Check: ${slice?.check ?? 'pass'}.`,
            },
          },
          { name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } },
        ],
        done: false,
      }
    }

    if (step === 0) {
      return {
        text: '',
        calls: [{ name: 'read_board', args: { since: 0, limit: 50 } }],
        done: false,
      }
    }

    if (slice !== undefined && !doneMessage(orchestrator, member.name)) {
      const state = this.simState.get(member.name) ?? {}
      if (state.checkpointed !== true) {
        state.checkpointed = true
        this.simState.set(member.name, state)
        const artifact = this.recordWork(orchestrator, member, slice)
        return {
          text: '',
          calls: [
            {
              name: 'post_message',
              args: {
                text: `[checkpoint] @${member.name} resumed after interruption; artifact ${artifact}.`,
              },
            },
          ],
          done: false,
        }
      }
      const artifact = join(orchestrator.artifactDir, `${member.name}.txt`)
      return {
        text: '',
        calls: [
          {
            name: 'post_message',
            args: {
              text: `@coordinator [done] ${slice.label ?? member.name} complete after resuming. Artifact: ${artifact}.`,
            },
          },
          { name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } },
        ],
        done: false,
      }
    }

    return {
      text: '',
      calls: [{ name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } }],
      done: false,
    }
  }

  private decideMonitor(
    orchestrator: SwarmOrchestrator,
    member: SwarmMemberRecord,
    delivery: SwarmTurnDelivery,
    step: number,
  ): PolicyDecision {
    if (delivery.kind === 'assignment') {
      orchestrator.startMonitorTimer(member.name)
      return {
        text: '',
        calls: [{ name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } }],
        done: false,
      }
    }
    if (step === 0) {
      return {
        text: '',
        calls: [{ name: 'read_board', args: { since: 0, limit: 100 } }],
        done: false,
      }
    }
    if (orchestrator.board.finished) {
      orchestrator.stopMonitorTimer(member.name)
      return { text: '', calls: [], done: true }
    }
    const status = orchestrator.board.status()
    const workers = status.members.filter(
      (m) => !m.killed && m.role === 'worker' && !isMonitorName(m.name) && !isNarratorName(m.name),
    )
    const stalled =
      workers.length > 0 && workers.every((m) => m.state === 'waiting' || m.state === 'stopped')
    if (stalled && !this.monitorAlerted) {
      this.monitorAlerted = true
      const waiting = workers.map((m) => m.name).join(', ')
      return {
        text: '',
        calls: [
          {
            name: 'post_message',
            args: {
              text: `@coordinator [stall] everyone is waiting (${waiting}); no one is coming.`,
            },
          },
        ],
        done: false,
      }
    }
    return {
      text: '',
      calls: [{ name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } }],
      done: false,
    }
  }

  private decideNarrator(
    orchestrator: SwarmOrchestrator,
    spec: ScenarioSpec,
    member: SwarmMemberRecord,
    step: number,
  ): PolicyDecision {
    if (step === 0) {
      return {
        text: '',
        calls: [{ name: 'read_board', args: { since: 0, limit: 200 } }],
        done: false,
      }
    }
    const status = orchestrator.board.status()
    orchestrator.writeView(member.name, {
      version: 1,
      as_of_seq: orchestrator.board.head,
      updated_at: new Date().toISOString(),
      headline: orchestrator.board.title || spec.goal,
      phase: {
        label: orchestrator.board.finished ? 'Done' : 'Running',
        index: orchestrator.board.finished ? 2 : 1,
        total: 2,
      },
      goal: {
        title: orchestrator.board.title || 'Swarm',
        line: orchestrator.board.finished ? 'Complete' : 'In progress',
      },
      running_summary: `${String(status.counts.live)} live members, ${String(status.counts.working)} working.`,
      threads: [],
      attention: [],
      workstreams: spec.slices.map((slice) => {
        const post = orchestrator.board.lastPostOf(slice.name)
        return {
          id: `ws-${slice.name}`,
          state: post !== null && /\[done\]/.test(post.text) ? 'done' : 'active',
          short: {
            title: slice.label ?? slice.name,
            line: post !== null ? `#${String(post.seq)} ${post.text.slice(0, 120)}` : 'waiting',
          },
          refs: [post !== null ? `#${String(post.seq)}` : `@${slice.name}`],
        }
      }),
      milestones: [],
      risks: [],
      now: {},
    })
    if (orchestrator.board.finished) {
      return { text: '', calls: [], done: true }
    }
    return {
      text: '',
      calls: [{ name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: false } }],
      done: false,
    }
  }

  private recordWork(
    orchestrator: SwarmOrchestrator,
    member: SwarmMemberRecord,
    slice: ScenarioSliceSpec | undefined,
  ): string {
    mkdirSync(orchestrator.artifactDir, { recursive: true })
    const file = join(orchestrator.artifactDir, `${member.name}.txt`)
    writeFileSync(
      file,
      [
        `member: ${member.name}`,
        `slice: ${slice?.name ?? member.name}`,
        `label: ${slice?.label ?? member.name}`,
        `owned: ${slice?.files ?? 'as briefed'}`,
        `check: ${slice?.check ?? 'pass'}`,
      ].join('\n') + '\n',
      'utf8',
    )
    return file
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

  private findInheritedFacts(
    memberName: string,
  ): { readonly header: string; readonly retry: string } | null {
    const conv = this.conversationsMap.get(memberName)
    if (conv === undefined) return null
    const text = conv.mutableMessages.map((m) => m.content).join('\n')
    const headerMatch = /header field is "([^"]+)"/i.exec(text)
    const retryMatch = /retry budget is (\d+)/i.exec(text)
    if (headerMatch?.[1] === undefined || retryMatch?.[1] === undefined) return null
    return { header: headerMatch[1], retry: retryMatch[1] }
  }

  private nextConvId(name: string): string {
    this.seqCounter += 1
    return `conv-${name}-${String(this.seqCounter)}-${this.workspaceRoot.length.toString()}-${this.swarmDir.length.toString()}`
  }
}

export function buildDefaultScenarioSpec(): ScenarioSpec {
  return {
    mode: 'default',
    title: 'API and Web Delivery',
    goal: 'Implement and verify API and Web slices',
    narrator: true,
    verifier: true,
    summary: 'All delivery slices verified.',
    slices: [
      {
        name: 'api',
        label: 'Backend API',
        brief: 'Own backend API handlers and post @coordinator [done].',
        workspace: 'share',
        files: 'src/api.ts',
        check: 'api unit tests',
      },
      {
        name: 'web',
        label: 'Web Frontend',
        brief: 'Own web frontend panel and post @coordinator [done].',
        workspace: 'branch',
        files: 'src/web.tsx',
        check: 'web ui tests',
      },
    ],
  }
}

export function buildForkScenarioSpec(): ScenarioSpec {
  return {
    mode: 'fork',
    title: 'Fork Handoff Drill',
    goal: 'Prove lossless fork handoff vs fresh worker',
    forkProbe: { source: 'seed' },
    summary: 'Fork probe complete.',
    slices: [
      {
        name: 'seed',
        label: 'Seed Context',
        brief: 'Establish auth spec and post @coordinator [done].',
        seedFactText: 'The authentication header field is "X-Swarm-Auth"; the retry budget is 5.',
      },
    ],
  }
}

export function buildQuotaScenarioSpec(): ScenarioSpec {
  return {
    mode: 'quota',
    title: 'Quota Pause Recovery',
    goal: 'Recover worker from quota exhaustion via model switch',
    quotaTarget: 'worker-a',
    summary: 'Quota drill complete.',
    slices: [
      {
        name: 'worker-a',
        label: 'Resilient Worker',
        brief: 'Complete slice work despite quota limit and post @coordinator [done].',
        quotaFailOnce: true,
      },
    ],
  }
}

export function buildStallScenarioSpec(): ScenarioSpec {
  return {
    mode: 'stall',
    title: 'Stall Recovery Drill',
    goal: 'Detect waiting stall via monitor and nudge worker to finish',
    monitor: true,
    summary: 'Stall drill complete.',
    slices: [
      {
        name: 'stuck',
        label: 'Paused Worker',
        brief: 'Wait quietly until nudged, then post @coordinator [done].',
      },
    ],
  }
}

export async function runScriptedScenario(
  options: RunScriptedScenarioOptions,
): Promise<RunScriptedScenarioResult> {
  const adapter = new ScriptedSwarmAdapter({
    swarmDir: options.dir,
    workspaceRoot: options.workspaceRoot,
    taskSpec: options.spec,
    scripted: true,
  })
  const orchestrator = new SwarmOrchestrator({
    dir: options.dir,
    swarmId: options.swarmId,
    workspaceRoot: options.workspaceRoot,
    ...(options.monitorIntervalMs !== undefined
      ? { monitorIntervalMs: options.monitorIntervalMs }
      : {}),
    logger: { warn: () => {}, error: () => {} },
    adapter,
  })
  adapter.attachOrchestrator(orchestrator)

  try {
    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    await adapter.runTurn('coordinator', {
      kind: 'user',
      reason: 'user',
      text: `/agy-swarm ${options.spec.goal}`,
      messages: [],
      triggerSeq: null,
      seqs: [],
    })

    const timeoutMs = options.timeoutMs ?? 8_000
    const startedAt = Date.now()
    while (Date.now() - startedAt < timeoutMs) {
      const narratorSettled =
        options.spec.narrator !== true ||
        (orchestrator.board.readOverviewView() !== null && adapter.hasRunningTurns() === false)
      if (orchestrator.board.finished && narratorSettled) break
      await sleep(25)
    }

    return {
      finished: orchestrator.board.finished,
      snapshot: orchestrator.board.snapshot(),
      messages: orchestrator.board.posts(),
      conversations: adapter.getConversationsSnapshot(),
    }
  } finally {
    orchestrator.close()
  }
}

function doneMessage(orchestrator: SwarmOrchestrator, name: string): boolean {
  const post = orchestrator.board.lastPostOf(name)
  return post !== null && /\[done\]/.test(post.text)
}

function donePost(orchestrator: SwarmOrchestrator, name: string): BoardPostRecord | null {
  const post = orchestrator.board.lastPostOf(name)
  return post !== null && /\[done\]/.test(post.text) ? post : null
}
