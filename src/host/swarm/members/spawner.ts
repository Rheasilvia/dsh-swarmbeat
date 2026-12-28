import type { Board } from '@host/board'
import {
  isMonitorMember,
  isNarratorMember,
  resolveEffectiveRole,
  type ResolvedAddIdentity,
  type SwarmExecutorModelConfig,
  type SwarmMemberRecord,
  type SwarmWorkspaceMode,
} from '@shared'
import type { WorkspaceManager } from '@host/workspace'
import type { SwarmAgentAdapter, SwarmMemberPrompt, SwarmPromptTarget } from '../adapter.ts'
import {
  createAddFailure,
  preflightAddWorkers,
  validateBoardPreflight,
  type ValidatedAddPlan,
} from './preflight.ts'
import type { SwarmAddArgs } from '../commands/schemas.ts'
import {
  DISPATCH_TURN_NOTE,
  resolveMemberWorkspaceMode,
  type PlannedMemberRequest,
} from '../helpers.ts'
import {
  buildRuntimeAddFailure,
  maybeMarkCoordinatorUnlockPending,
  spawnWorkerMember,
  VERIFIER_SCOPE_NOTE,
  type AddedMemberSummary,
  type SwarmAddOutcome,
} from './spawn.ts'

export interface WorkerSpawnerOptions {
  readonly board: Board
  readonly workspaces: WorkspaceManager
  readonly adapter: SwarmAgentAdapter
  readonly getDefaultWorkspaceMode: () => SwarmWorkspaceMode
  readonly getMaxLiveWorkers: () => number
  readonly getExecutorModelConfig?: () => SwarmExecutorModelConfig
  readonly channelsEnabled?: boolean
  readonly isClosed: () => boolean
  readonly isClosingOrFinished: () => boolean
  readonly startMonitorTimer: (name: string) => void
  readonly onMemberWorkspaceReady?: (name: string) => void | Promise<void>
  readonly onMemberSpawnFailed?: (name: string) => void
  readonly assembleMemberPrompt: (target: SwarmPromptTarget) => SwarmMemberPrompt
}

export class WorkerSpawner {
  readonly #opts: WorkerSpawnerOptions
  readonly #chOn: boolean
  readonly #reserved = new Set<string>()
  readonly #missed = new Map<string, Set<number>>()
  #adding = 0

  constructor(options: WorkerSpawnerOptions) {
    this.#opts = options
    this.#chOn = options.channelsEnabled ?? true
  }

  hasPendingAdds(): boolean {
    return this.#adding > 0
  }

  async addWorkers(adder: SwarmMemberRecord, args: SwarmAddArgs): Promise<SwarmAddOutcome> {
    const o = this.#opts
    if (o.isClosingOrFinished()) {
      return createAddFailure(
        'invalid_request',
        'cannot add members to a closing or finished swarm',
      )
    }
    this.#adding += 1
    try {
      let executorConfig: SwarmExecutorModelConfig | undefined
      try {
        executorConfig = o.getExecutorModelConfig?.()
      } catch (error) {
        const detail =
          error instanceof Error && error.message.trim().length > 0
            ? error.message.trim()
            : 'Executor settings are unavailable. Update Executor settings in /swarmit settings.'
        return createAddFailure('invalid_request', detail)
      }
      const prepared = await preflightAddWorkers(
        o.board,
        o.adapter,
        o.getMaxLiveWorkers(),
        this.#reserved,
        adder,
        args,
        this.#chOn,
        executorConfig,
      )
      if (!prepared.ok) return prepared
      if (o.isClosingOrFinished()) {
        return createAddFailure(
          'invalid_request',
          'cannot add members to a closing or finished swarm',
        )
      }
      const confirmed = validateBoardPreflight(
        o.board,
        o.getMaxLiveWorkers(),
        this.#reserved,
        adder.name,
        args,
        prepared.requests,
        this.#chOn,
      )
      if (!confirmed.ok) return confirmed
      const plan: ValidatedAddPlan = {
        references: {
          ...(args.thread_id !== undefined ? { thread_id: args.thread_id } : {}),
          ...(args.task_id !== undefined ? { task_id: args.task_id } : {}),
        },
        requests: prepared.requests,
        identities: confirmed.identities,
        homeChannel: confirmed.homeChannel,
        effectiveChannels: confirmed.effectiveChannels,
        selection: prepared.selection,
        forkSource: confirmed.forkSource,
        forkSnapshot: prepared.forkSnapshot,
      }
      return await this.#withReservedNames(plan.requests, () => this.#spawnPlan(adder, args, plan))
    } finally {
      this.#adding -= 1
    }
  }

  async #withReservedNames<T>(
    requests: readonly PlannedMemberRequest[],
    fn: () => Promise<T>,
  ): Promise<T> {
    for (const request of requests) this.#reserved.add(request.name)
    try {
      return await fn()
    } finally {
      for (const request of requests) this.#reserved.delete(request.name)
    }
  }

  #recordMissedMentions(memberName: string, seqs: readonly number[]): void {
    const existing = this.#missed.get(memberName) ?? new Set<number>()
    for (const seq of seqs) existing.add(seq)
    if (existing.size > 0) this.#missed.set(memberName, existing)
  }

  async #spawnPlan(
    adder: SwarmMemberRecord,
    args: SwarmAddArgs,
    plan: ValidatedAddPlan,
  ): Promise<SwarmAddOutcome> {
    const o = this.#opts
    const added: AddedMemberSummary[] = []
    const startedNames: string[] = []

    for (let index = 0; index < plan.requests.length; index += 1) {
      const request = plan.requests[index]!
      try {
        const fallbackRole = resolveEffectiveRole({ name: request.name })
        const identity: ResolvedAddIdentity = plan.identities.get(request.name) ?? {
          role: fallbackRole,
          publicRole: fallbackRole === 'coordinator' ? 'worker' : fallbackRole,
        }
        const role = identity.role
        const workspaceKind = resolveMemberWorkspaceMode(
          args.workspace,
          o.getDefaultWorkspaceMode(),
          {
            name: request.name,
            role,
            ...(identity.duty !== undefined ? { duty: identity.duty } : {}),
            public_role: identity.publicRole,
          },
        )
        const summary = await spawnWorkerMember({
          board: o.board,
          workspaces: o.workspaces,
          adapter: o.adapter,
          isClosed: o.isClosed,
          assembleMemberPrompt: o.assembleMemberPrompt,
          adder,
          role,
          ...(identity.duty !== undefined ? { duty: identity.duty } : {}),
          publicRole: identity.publicRole,
          requestedWorkspace: args.workspace,
          paths: args.paths,
          workspaceKind,
          plan,
          request,
          pendingMissedSeqs: this.#missed.get(request.name),
          onMissedMentions: (seqs) => this.#recordMissedMentions(request.name, seqs),
          ...(o.onMemberWorkspaceReady !== undefined
            ? { onMemberWorkspaceReady: o.onMemberWorkspaceReady }
            : {}),
          ...(o.onMemberSpawnFailed !== undefined
            ? { onMemberSpawnFailed: o.onMemberSpawnFailed }
            : {}),
        })
        this.#missed.delete(request.name)
        if (isMonitorMember({ name: request.name, role })) o.startMonitorTimer(request.name)
        startedNames.push(request.name)
        added.push(summary)
      } catch (error) {
        if (startedNames.length > 0) maybeMarkCoordinatorUnlockPending(o.board, adder.name)
        return buildRuntimeAddFailure(
          error,
          startedNames,
          request.name,
          plan.requests.slice(index + 1).map((entry) => entry.name),
        )
      }
    }

    const unlockPendingNote = maybeMarkCoordinatorUnlockPending(o.board, adder.name)
    const baseNote =
      added.length > 1 ? `Added ${String(added.length)} workers.` : `Added ${added[0]?.name ?? ''}.`
    const narratorNames = added
      .filter((entry) => {
        const entryRole = plan.identities.get(entry.name)?.role
        return isNarratorMember({
          name: entry.name,
          ...(entryRole !== undefined ? { role: entryRole } : {}),
        })
      })
      .map((entry) => entry.name)
    const narratorNote =
      narratorNames.length > 0
        ? ` Read-only observer (${narratorNames.join(', ')}): updates view.json only and cannot call post_message or post [done]; never wait for board posts from it.`
        : ''
    const verifierNote = added.some(
      (entry) => plan.identities.get(entry.name)?.publicRole === 'verifier',
    )
      ? ' ' + VERIFIER_SCOPE_NOTE
      : ''
    const unlockNote = unlockPendingNote ? ` ${DISPATCH_TURN_NOTE}` : ''
    return {
      ok: true,
      members: added,
      note: `${baseNote}${narratorNote}${verifierNote}${unlockNote}`,
    }
  }
}
