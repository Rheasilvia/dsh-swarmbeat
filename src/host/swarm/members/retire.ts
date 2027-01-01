import type { Board } from '@host/board'
import { assessHandoff, type WorkspaceLocation } from '@host/workspace'
import {
  deriveMemberState,
  isCoordinatorMember,
  memberWorkspacesOf,
  type SwarmMemberRecord,
} from '@shared'
import type { SwarmAgentAdapter } from '../adapter.ts'
import type { MemberRemoval } from './control.ts'

export interface SwarmRetireToolOutcome {
  readonly ok: true
  readonly name: string
  readonly retired: true
  readonly already_retired?: boolean
  readonly retired_at: string
  readonly retired_seq: number
  readonly note: string
  readonly open_board: string
}

export class MemberRetireCoordinator {
  readonly #busy = new Set<string>()

  isRetiring(name: string): boolean {
    return this.#busy.has(name.toLowerCase())
  }

  async execute(
    deps: {
      readonly board: Board
      readonly workspaces: WorkspaceLocation
      readonly adapter: SwarmAgentAdapter
      readonly confirm: (targets: readonly SwarmMemberRecord[]) => void
      readonly isClosed: () => boolean
      readonly onMemberRemoved: (name: string) => void
      readonly onRetired: () => void
    },
    actor: SwarmMemberRecord,
    input: MemberRemoval,
  ): Promise<Omit<SwarmRetireToolOutcome, 'open_board'>> {
    if (!isCoordinatorMember(actor)) {
      throw new Error('only the coordinator can retire swarm members')
    }
    if (deps.isClosed() || deps.board.finished) {
      throw new Error('cannot retire members on a closed or finished swarm')
    }
    const target = deps.board.member(input.name)
    if (target === null) {
      throw new Error(`no swarm member named ${JSON.stringify(input.name)}`)
    }
    if (isCoordinatorMember(target)) {
      throw new Error('the coordinator cannot be retired')
    }
    if (target.killed) {
      throw new Error(`member @${target.name} has already been killed`)
    }
    if (target.retired === true) {
      return {
        ok: true,
        name: target.name,
        retired: true,
        already_retired: true,
        retired_at: target.retired_at ?? new Date().toISOString(),
        retired_seq: target.retired_seq ?? deps.board.head,
        note: `Member @${target.name} is already retired.`,
      }
    }
    const lower = target.name.toLowerCase()
    if (this.#busy.has(lower)) {
      throw new Error(`retirement for @${target.name} is already in progress`)
    }
    this.#busy.add(lower)
    try {
      const state = deriveMemberState(target)
      if (state === 'working') {
        throw new Error(
          `member @${target.name} still has an active turn; wait for it to park before retiring`,
        )
      }
      if (target.manual_pause) {
        throw new Error(
          `member @${target.name} is manually paused (${target.manual_pause.state}); resolve pause before retiring`,
        )
      }
      const session = target.dsh_session_id ?? target.conversation_id
      const workspaces = memberWorkspacesOf(target)
      const owned = workspaces.filter((ws) => ws.kind !== 'inherit')
      const confirmStopped = async () => {
        if (deps.adapter.isMemberStopped === undefined && owned.length === 0) return
        if (!(await deps.adapter.isMemberStopped?.(target))) {
          throw new Error(
            `cannot confirm member @${target.name} is stopped; seat and workspace files were preserved`,
          )
        }
      }
      await confirmStopped()
      const proofs = []
      for (const ws of owned) {
        proofs.push(await assessHandoff(deps.workspaces, ws))
      }
      if (proofs.length) await confirmStopped()
      for (const recheck of proofs) await recheck()
      if (deps.isClosed() || deps.board.finished) {
        throw new Error('cannot retire members on a closed or finished swarm')
      }
      const latest = deps.board.member(target.name)
      if (
        latest === null ||
        latest.killed ||
        latest.retired === true ||
        (latest.dsh_session_id ?? latest.conversation_id) !== session ||
        memberWorkspacesOf(latest).length !== workspaces.length ||
        workspaces.some((ws, index) => memberWorkspacesOf(latest)[index] !== ws)
      ) {
        throw new Error(`member @${target.name} state changed during retirement`)
      }
      if (deriveMemberState(latest) === 'working' || latest.manual_pause) {
        throw new Error(`member @${target.name} became active or paused during retirement`)
      }
      const obligations = deps.board.tasks.hasOpenObligationsForMember(latest.name)
      if (obligations.ownedTasks.length > 0) {
        throw new Error(
          `member @${target.name} still owns unfinished tasks: ${obligations.ownedTasks.join(', ')}`,
        )
      }
      if (obligations.pendingReviews.length > 0) {
        throw new Error(
          `member @${target.name} still has pending independent reviews: ${obligations.pendingReviews.join(', ')}`,
        )
      }
      deps.confirm([latest])
      const retiredAt = new Date().toISOString()
      const retiredSeq = deps.board.head
      deps.board.transitionMember(target.name, {
        type: 'retire',
        retiredAt,
        retiredSeq,
      })
      deps.onMemberRemoved(target.name)
      await deps.adapter.stopMember(target)
      deps.onRetired()
      return {
        ok: true,
        name: target.name,
        retired: true,
        retired_at: retiredAt,
        retired_seq: retiredSeq,
        note: `Retired @${target.name}. Name and history remain reserved; quota slot released.`,
      }
    } finally {
      this.#busy.delete(lower)
    }
  }
}
