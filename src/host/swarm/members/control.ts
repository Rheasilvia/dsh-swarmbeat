import { z } from 'zod'
import {
  isAuxiliaryMember,
  isCoordinatorMember,
  type MemberManualPause,
  type SwarmMemberRecord,
} from '@shared'
import type { Board } from '@host/board'
import type { WakeEngine } from '@host/wake'
import type { SwarmAgentAdapter } from '../adapter.ts'
import { collectPendingMentions } from '../mentions.ts'

const name = z
  .string()
  .trim()
  .regex(/^@?[^@\s]+$/u)
  .transform((value) => value.replace(/^@/u, '').toLowerCase())
const instruction = z.string().trim().min(1)
const brief = instruction.max(8192).optional()

export const MemberControlSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('stop'), name, instruction }),
  z.strictObject({ action: z.literal('interrupt'), name, instruction, brief }),
  z.strictObject({ action: z.literal('resume'), name, brief }),
])

export const MemberRemovalSchema = z.strictObject({
  action: z.enum(['kill', 'retire']),
  name,
  reason: z.string().trim().max(500).optional(),
})

export type MemberRemoval = z.infer<typeof MemberRemovalSchema>

export type MemberControlResult =
  | {
      readonly ok: true
      readonly name: string
      readonly state: 'paused' | 'resumed' | 'stopped'
      readonly note: string
    }
  | {
      readonly ok: false
      readonly name: string
      readonly state: 'stopping' | 'unconfirmed'
      readonly code: 'stop_unconfirmed'
      readonly reason: string
    }

interface Request {
  readonly id: string
  readonly text: string
  readonly targets: Map<SwarmMemberRecord, { session: string | null; turn: number | null }>
}

const sessionOf = (member: SwarmMemberRecord) => member.dsh_session_id ?? member.conversation_id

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
      targets.set(worker, {
        session: sessionOf(worker),
        turn: this.adapter.memberTurn?.(worker) ?? null,
      })
    }
    this.#request = { id, text: text.trim(), targets }
  }

  #currentTarget(request: Request, member: SwarmMemberRecord) {
    const target = request.targets.get(member)
    if (
      target &&
      target.session === sessionOf(member) &&
      target.turn === (this.adapter.memberTurn?.(member) ?? null)
    )
      return target
    return undefined
  }

  removalGuard(action: 'kill' | 'retire') {
    const request = this.#request
    return (targets: readonly SwarmMemberRecord[]) => {
      const names = targets.map((m) => '@' + m.name).join(' ')
      const order = `confirm ${action} ${names}`
      const zh = (action === 'kill' ? '确认永久终止 ' : '确认永久退场 ') + names
      if (
        !request ||
        request !== this.#request ||
        this.closed() ||
        ![order, zh].includes(request.text.toLowerCase()) ||
        targets.some((m) => this.#busy.has(m.name) || !this.#currentTarget(request, m))
      )
        throw new Error(
          `Permanent ${action} reserves names. User must send "${order}" or "${zh}" alone. Use stop for offline or interrupt to pause.`,
        )
      this.clear()
    }
  }

  async execute(
    actor: SwarmMemberRecord,
    input: z.infer<typeof MemberControlSchema>,
  ): Promise<MemberControlResult> {
    if (!isCoordinatorMember(actor))
      throw new Error('Only the coordinator can stop, interrupt or resume members.')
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
          'Stop or interrupt requires the exact latest user instruction from this coordinator turn.',
        )
      const offline = input.action === 'stop'
      if (offline) {
        if (
          isAuxiliaryMember(member) ||
          !request.text
            .toLowerCase()
            .split(/[^a-z0-9_-]+/u)
            .includes(name)
        )
          throw new Error('Stop requires a worker or verifier named in the user instruction.')
        if (member.manual_pause || member.paused)
          throw new Error(
            'Resolve the existing pause first. Manual pause requires explicit resume.',
          )
        if (member.status === 'stopped') return this.#stopped(name)
      }
      if (member.manual_pause) return this.#report(member.manual_pause, name)
      const target = this.#currentTarget(request, member)
      if (!target?.session || target.turn === null)
        throw new Error('The original member task is no longer active. Do not cancel a later task.')
      if (!this.adapter.interruptMember)
        throw new Error('This host cannot interrupt a member safely.')
      request.targets.delete(member)
      const pause: MemberManualPause = {
        session: target.session,
        turn: target.turn,
        id: request.id,
        state: 'stopping',
        brief: offline ? '' : (input.brief ?? ''),
      }
      this.#hold(member, pause)
      let confirmed = false
      try {
        confirmed = await this.adapter.interruptMember(member, pause)
        if (confirmed && offline) {
          this.#requireCurrent(member, pause)
          confirmed = this.#request === request && this.adapter.memberTurn?.(member) === pause.turn
          if (confirmed) {
            await this.adapter.stopMember(member)
            confirmed = (await this.adapter.isMemberStopped?.(member)) === true
          }
        }
      } catch {
        confirmed = false
      }
      this.#requireCurrent(member, pause)
      if (confirmed && offline) {
        this.board.transitionMember(name, {
          type: 'stop',
          waitSince: this.board.head,
          clearManualPause: true,
        })
        return this.#stopped(name)
      }
      const result: MemberManualPause = { ...pause, state: confirmed ? 'paused' : 'unconfirmed' }
      this.#hold(member, result)
      if (confirmed && result.brief && this.#request === request)
        return await this.#resume(member, result.brief)
      return this.#report(result, name)
    } finally {
      this.#busy.delete(name)
    }
  }

  #stopped(name: string): MemberControlResult {
    return {
      ok: true,
      name,
      state: 'stopped',
      note: `Offline. Wake this session via post_message to:["@${name}"].`,
    }
  }

  #report(pause: MemberManualPause, name: string): MemberControlResult {
    const { state } = pause
    if (state === 'paused') return { ok: true, name, state, note: 'Paused. Use resume to restart.' }
    return {
      ok: false,
      name,
      state,
      code: 'stop_unconfirmed',
      reason: 'Do not start another writer. Explicit resume rechecks safety.',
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
      pause.session !== sessionOf(member)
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
