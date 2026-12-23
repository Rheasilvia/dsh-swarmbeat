import type { Board } from '@host/board'
import {
  isMonitorMember,
  isNarratorMember,
  resolveEffectiveRole,
  type ResolvedAddIdentity,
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
} from './add-preflight.ts'
import type { SwarmAddArgs } from './command-schemas.ts'
import { resolveMemberWorkspaceMode, type PlannedMemberRequest } from './helpers.ts'
import {
  buildRuntimeAddFailure,
  maybeMarkCoordinatorUnlockPending,
  spawnWorkerMember,
  type AddedMemberSummary,
  type SwarmAddOutcome,
} from './worker-spawn.ts'

export interface WorkerSpawnerOptions {
  readonly board: Board
  readonly workspaces: WorkspaceManager
  readonly adapter: SwarmAgentAdapter
  readonly getDefaultWorkspaceMode: () => SwarmWorkspaceMode
  readonly getMaxLiveWorkers: () => number
  readonly channelsEnabled?: boolean
  readonly isClosed: () => boolean
  readonly isClosingOrFinished: () => boolean
  readonly startMonitorTimer: (name: string) => void
  readonly onMemberWorkspaceReady?: (name: string) => void | Promise<void>
  readonly onMemberSpawnFailed?: (name: string) => void
  readonly assembleMemberPrompt: (target: SwarmPromptTarget) => SwarmMemberPrompt
}

export class WorkerSpawner {
  private readonly board: Board
  private readonly workspaces: WorkspaceManager
  private readonly adapter: SwarmAgentAdapter
  private readonly getDefaultWorkspaceMode: () => SwarmWorkspaceMode
  private readonly getMaxLiveWorkers: () => number
  private readonly channelsEnabled: boolean
  private readonly isClosed: () => boolean
  private readonly isClosingOrFinished: () => boolean
  private readonly startMonitorTimer: (name: string) => void
  private readonly onMemberWorkspaceReady: ((name: string) => void | Promise<void>) | undefined
  private readonly onMemberSpawnFailed: ((name: string) => void) | undefined
  private readonly assembleMemberPrompt: (target: SwarmPromptTarget) => SwarmMemberPrompt
  private readonly reservedWorkerNames = new Set<string>()
  private readonly missedMentions = new Map<string, Set<number>>()
  private pendingAdds = 0

  constructor(options: WorkerSpawnerOptions) {
    this.board = options.board
    this.workspaces = options.workspaces
    this.adapter = options.adapter
    this.getDefaultWorkspaceMode = options.getDefaultWorkspaceMode
    this.getMaxLiveWorkers = options.getMaxLiveWorkers
    this.channelsEnabled = options.channelsEnabled ?? true
    this.isClosed = options.isClosed
    this.isClosingOrFinished = options.isClosingOrFinished
    this.startMonitorTimer = options.startMonitorTimer
    this.onMemberWorkspaceReady = options.onMemberWorkspaceReady
    this.onMemberSpawnFailed = options.onMemberSpawnFailed
    this.assembleMemberPrompt = options.assembleMemberPrompt
  }

  hasPendingAdds(): boolean {
    return this.pendingAdds > 0
  }

  async addWorkers(adder: SwarmMemberRecord, args: SwarmAddArgs): Promise<SwarmAddOutcome> {
    if (this.isClosingOrFinished()) {
      return createAddFailure(
        'invalid_request',
        'cannot add members to a closing or finished swarm',
      )
    }
    this.pendingAdds += 1
    try {
      const maxLiveWorkers = this.getMaxLiveWorkers()
      const prepared = await preflightAddWorkers(
        this.board,
        this.adapter,
        maxLiveWorkers,
        this.reservedWorkerNames,
        adder,
        args,
        this.channelsEnabled,
      )
      if (!prepared.ok) {
        return prepared
      }
      if (this.isClosingOrFinished()) {
        return createAddFailure(
          'invalid_request',
          'cannot add members to a closing or finished swarm',
        )
      }
      const confirmed = validateBoardPreflight(
        this.board,
        this.getMaxLiveWorkers(),
        this.reservedWorkerNames,
        adder.name,
        args,
        prepared.requests,
        this.channelsEnabled,
      )
      if (!confirmed.ok) {
        return confirmed
      }
      const plan: ValidatedAddPlan = {
        requests: prepared.requests,
        identities: confirmed.identities,
        homeChannel: confirmed.homeChannel,
        effectiveChannels: confirmed.effectiveChannels,
        model: prepared.model,
        forkSource: confirmed.forkSource,
        forkSnapshot: prepared.forkSnapshot,
      }
      return await this.withReservedNames(plan.requests, () => this.spawnPlan(adder, args, plan))
    } finally {
      this.pendingAdds -= 1
    }
  }

  private async withReservedNames<T>(
    requests: readonly PlannedMemberRequest[],
    fn: () => Promise<T>,
  ): Promise<T> {
    for (const request of requests) {
      this.reservedWorkerNames.add(request.name)
    }
    try {
      return await fn()
    } finally {
      for (const request of requests) {
        this.reservedWorkerNames.delete(request.name)
      }
    }
  }

  private recordMissedMentions(memberName: string, seqs: readonly number[]): void {
    const existing = this.missedMentions.get(memberName) ?? new Set<number>()
    for (const seq of seqs) {
      existing.add(seq)
    }
    if (existing.size > 0) {
      this.missedMentions.set(memberName, existing)
    }
  }

  private async spawnPlan(
    adder: SwarmMemberRecord,
    args: SwarmAddArgs,
    plan: ValidatedAddPlan,
  ): Promise<SwarmAddOutcome> {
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
          this.getDefaultWorkspaceMode(),
          {
            name: request.name,
            role,
            ...(identity.duty !== undefined ? { duty: identity.duty } : {}),
            public_role: identity.publicRole,
          },
        )
        const summary = await spawnWorkerMember({
          board: this.board,
          workspaces: this.workspaces,
          adapter: this.adapter,
          isClosed: this.isClosed,
          assembleMemberPrompt: this.assembleMemberPrompt,
          adder,
          role,
          ...(identity.duty !== undefined ? { duty: identity.duty } : {}),
          publicRole: identity.publicRole,
          requestedWorkspace: args.workspace,
          workspaceKind,
          plan,
          request,
          pendingMissedSeqs: this.missedMentions.get(request.name),
          onMissedMentions: (seqs) => {
            this.recordMissedMentions(request.name, seqs)
          },
          ...(this.onMemberWorkspaceReady !== undefined
            ? { onMemberWorkspaceReady: this.onMemberWorkspaceReady }
            : {}),
          ...(this.onMemberSpawnFailed !== undefined
            ? { onMemberSpawnFailed: this.onMemberSpawnFailed }
            : {}),
        })
        this.missedMentions.delete(request.name)
        if (isMonitorMember({ name: request.name, role })) {
          this.startMonitorTimer(request.name)
        }
        startedNames.push(request.name)
        added.push(summary)
      } catch (error) {
        if (startedNames.length > 0) {
          maybeMarkCoordinatorUnlockPending(this.board, adder.name)
        }
        return buildRuntimeAddFailure(
          error,
          startedNames,
          request.name,
          plan.requests.slice(index + 1).map((entry) => entry.name),
        )
      }
    }

    const unlockPendingNote = maybeMarkCoordinatorUnlockPending(this.board, adder.name)
    const firstName = added[0]?.name ?? ''
    const baseNote =
      added.length > 1 ? `Added ${String(added.length)} workers.` : `Added ${firstName}.`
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
    const unlockNote = unlockPendingNote
      ? ' Board tools (read_board, post_message, swarm_wait, stage_artifact) are not available until your next turn: stop calling tools and end this turn with a brief reply to the user—workers must @coordinator to wake you.'
      : ''
    return {
      ok: true,
      members: added,
      note: `${baseNote}${narratorNote}${unlockNote}`,
    }
  }
}
