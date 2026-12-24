import type { Board } from '@host/board'
import type { WakeLogger } from '@host/wake'
import { isNarratorMember, type SwarmOverviewView } from '@shared'
import { reconcileDonePost, reconcileOverviewReel } from './stage-reconcile.ts'
import { StageWorkspaceWatcher } from './stage-watcher.ts'

export interface StageDiscoveryCoordinatorOptions {
  readonly board: Board
  readonly workspaceRoot: string
  readonly debounceMs?: number
  readonly logger?: WakeLogger
  readonly isClosed: () => boolean
}

export class StageDiscoveryCoordinator {
  private readonly opts: StageDiscoveryCoordinatorOptions
  private readonly watcher: StageWorkspaceWatcher
  private readonly unsubPost: () => void
  private readonly unsubStage: () => void
  private closed = false

  constructor(options: StageDiscoveryCoordinatorOptions) {
    this.opts = options
    this.watcher = new StageWorkspaceWatcher({
      board: options.board,
      workspaceRoot: options.workspaceRoot,
      ...(options.debounceMs !== undefined ? { debounceMs: options.debounceMs } : {}),
      ...(options.logger !== undefined ? { logger: options.logger } : {}),
      isClosed: () => this.isStopped(),
    })
    this.unsubPost = options.board.onPost((message) => {
      if (!this.isStopped()) {
        this.runSafe('stage discovery post reconciliation failed', () =>
          reconcileDonePost(options.board, message),
        )
      }
    })
    this.unsubStage = options.board.onStageChange((snapshot) => {
      this.runSafe('stage discovery snapshot notification failed', () =>
        this.watcher.noteCommittedSnapshot(snapshot),
      )
    })
  }

  private isStopped(checkFinished = false): boolean {
    return this.closed || this.opts.isClosed() || (checkFinished && this.opts.board.finished)
  }

  private logWarn(context: string, error: unknown): void {
    this.opts.logger?.warn(`${context}: ${error instanceof Error ? error.message : String(error)}`)
  }

  private runSafe(context: string, fn: () => void): void {
    try {
      fn()
    } catch (error: unknown) {
      this.logWarn(context, error)
    }
  }

  private watchByName(memberName: string, context: string): Promise<void> {
    if (this.isStopped(true)) return Promise.resolve()
    try {
      const member = this.opts.board.member(memberName)
      if (member !== null) return this.watcher.watchMember(member)
    } catch (error: unknown) {
      this.logWarn(`${context} for ${memberName}`, error)
    }
    return Promise.resolve()
  }

  start(): void {
    if (this.isStopped(true)) return
    this.refreshDisk()
    this.reconcileDisk()
    this.runSafe('stage watcher startup failed', () => this.watcher.startAllActive())
  }

  onMemberSpawned(memberName: string): Promise<void> {
    return this.watchByName(memberName, 'stage watcher spawn failed')
  }

  onMemberActivated(memberName: string): void {
    void this.watchByName(memberName, 'stage watcher activation failed')
  }

  onMemberKilled(memberName: string): void {
    this.runSafe(`stage watcher stop failed for ${memberName}`, () =>
      this.watcher.stopMember(memberName),
    )
  }

  onMemberTurnEnd(memberName: string): void {
    if (this.isStopped()) return
    const member = this.opts.board.member(memberName)
    if (member !== null && !member.killed && isNarratorMember(member)) {
      this.reconcileDisk()
    }
  }

  reconcileOverview(view: SwarmOverviewView): void {
    if (!this.isStopped()) {
      this.runSafe('stage discovery overview reconciliation failed', () =>
        reconcileOverviewReel(this.opts.board, view),
      )
    }
  }

  onSwarmFinished(): void {
    this.watcher.stopAll()
    this.refreshDisk()
    this.reconcileDisk()
  }

  close(): void {
    this.closed = true
    this.unsubPost()
    this.unsubStage()
    this.watcher.close()
  }

  private refreshDisk(): void {
    if (!this.isStopped()) {
      this.runSafe('stage discovery disk refresh failed', () =>
        this.opts.board.refreshStageReleaseState(),
      )
    }
  }

  private reconcileDisk(): void {
    if (!this.isStopped()) {
      this.runSafe('stage discovery disk overview reconciliation failed', () => {
        const view = this.opts.board.readOverviewView()
        if (view !== null) reconcileOverviewReel(this.opts.board, view)
      })
    }
  }
}
