import { z } from 'zod'
import { isCoordinatorMember, type MemberManualPause, type SwarmMemberRecord } from '@shared'
import type { Board } from '@host/board'
import type { WakeEngine } from '@host/wake'
import type { SwarmAgentAdapter } from '../adapter.ts'
import { collectPendingMentions } from '../mentions.ts'

const fields = {
  name: z
    .string()
    .trim()
    .min(1)
    .transform((name) => name.replace(/^@/u, '').toLowerCase()),
  brief: z.string().trim().min(1).max(8192).optional(),
}

export const MemberControlSchema = z.discriminatedUnion('action', [
  z.object({ ...fields, action: z.literal('interrupt'), instruction: z.string().trim().min(1) }),
  z.object({ ...fields, action: z.literal('resume') }),
])

export interface MemberControlResult {
  readonly ok: true
  readonly name: string
  readonly state: MemberManualPause['state'] | 'resumed'
  readonly note: string
}

interface Request {
  readonly id: string
  readonly text: string
  readonly targets: Map<string, { session: string; turn: number }>
}

export class MemberControl {
  #request: Request | null = null
  readonly #busy = new Set<string>()

  constructor(
    private readonly board: Board,
    private readonly wake: WakeEngine,
    private readonly adapter: SwarmAgentAdapter,
    private readonly closed: () => boolean,
    private readonly emit: () => void,
  ) {}

  clear(): void {
    this.#request = null
  }

  acceptUserMessage(id: string, text: string): void {
    const targets: Request['targets'] = new Map()
    for (const worker of this.board.workers()) {
      const session = worker.dsh_session_id ?? worker.conversation_id
      if (!session || worker.manual_pause || worker.finished) continue
      const turn = this.adapter.memberTurn?.(worker)
      if (typeof turn === 'number') targets.set(worker.name, { session, turn })
    }
    this.#request = { id, text: text.trim(), targets }
  }

  async execute(
    actor: SwarmMemberRecord,
    input: z.infer<typeof MemberControlSchema>,
  ): Promise<MemberControlResult> {
    if (!isCoordinatorMember(actor))
      throw new Error('Only the coordinator can interrupt or resume members.')
    const member = this.board.member(input.name)
    if (
      this.closed() ||
      !member ||
      member.killed ||
      member.retired === true ||
      member.finished ||
      isCoordinatorMember(member)
    )
      throw new Error('Name one active swarm member.')
    const name = member.name
    if (this.#busy.has(name))
      throw new Error('A control request for @' + name + ' is still pending.')
    this.#busy.add(name)
    try {
      if (input.action === 'resume') return await this.#resume(member, input.brief)
      const request = this.#request
      if (!request || request.text !== input.instruction)
        throw new Error(
          'Interrupt requires the exact latest user instruction from this coordinator turn.',
        )
      if (member.manual_pause) return this.#report(member.manual_pause, name)
      const target = request.targets.get(name)
      if (
        !target ||
        target.session !== (member.dsh_session_id ?? member.conversation_id) ||
        this.adapter.memberTurn?.(member) !== target.turn
      )
        throw new Error('The original member task is no longer active. Do not cancel a later task.')
      if (!this.adapter.interruptMember)
        throw new Error('This host cannot interrupt a member safely.')
      request.targets.delete(name)
      const pause: MemberManualPause = {
        ...target,
        id: request.id,
        state: 'stopping',
        brief: input.brief ?? '',
      }
      this.#hold(member, pause)
      let confirmed = false
      try {
        confirmed = await this.adapter.interruptMember(member, pause)
      } catch {
        confirmed = false
      }
      this.#requireCurrent(member, pause)
      const result: MemberManualPause = { ...pause, state: confirmed ? 'paused' : 'unconfirmed' }
      this.#hold(member, result)
      if (confirmed && result.brief && this.#request === request)
        return await this.#resume(member, result.brief)
      return this.#report(result, name)
    } finally {
      this.#busy.delete(name)
    }
  }

  #report(pause: MemberManualPause, name: string): MemberControlResult {
    return {
      ok: true,
      name,
      state: pause.state,
      note:
        pause.state === 'paused'
          ? 'Stop confirmed. Only explicit resume will restart this member.'
          : 'Stop requested but the turn or background work is not confirmed stopped. Do not start another writer. Check again with explicit resume.',
    }
  }

  #hold(member: SwarmMemberRecord, pause: MemberManualPause): void {
    this.board.transitionMember(member.name, { type: 'hold', pause })
    this.emit()
  }

  #requireCurrent(member: SwarmMemberRecord, pause: MemberManualPause): void {
    if (
      this.closed() ||
      member.killed ||
      member.finished ||
      this.board.member(member.name) !== member ||
      member.manual_pause !== pause ||
      pause.session !== (member.dsh_session_id ?? member.conversation_id)
    )
      throw new Error('The member or task changed while stopping.')
  }

  async #resume(
    member: SwarmMemberRecord,
    brief: string | undefined,
  ): Promise<MemberControlResult> {
    const { manual_pause: pause, name } = member
    if (!pause)
      throw new Error(`There's no manual pause. Send work via post_message to:["@${name}"].`)
    this.#requireCurrent(member, pause)
    const stopped = await this.adapter.isMemberStopped?.(member, pause)
    this.#requireCurrent(member, pause)
    if (!stopped) {
      const pending: MemberManualPause = {
        ...pause,
        state: 'unconfirmed',
        brief: brief ?? pause.brief,
      }
      this.#hold(member, pending)
      return this.#report(pending, name)
    }
    const task = brief ?? pause.brief
    this.board.transitionMember(name, { type: 'release_hold' })
    try {
      const updates = collectPendingMentions(this.wake, member)
      const text = [
        '[board] Explicitly resumed by the coordinator.',
        task || 'Continue the interrupted assignment.',
        updates?.text,
      ]
        .filter(Boolean)
        .join('\n')
      await this.adapter.deliverTurn(member, {
        kind: 'wake',
        reason: 'manual_resume',
        text,
        messages: [],
        triggerSeq: null,
        seqs: updates?.seqs ?? [],
      })
    } catch (error) {
      if (!this.closed() && !member.killed && !member.manual_pause)
        this.#hold(member, { ...pause, state: 'paused', brief: task })
      throw error
    }
    return { ok: true, name, state: 'resumed', note: 'Resumed the same member and workspace.' }
  }
}
