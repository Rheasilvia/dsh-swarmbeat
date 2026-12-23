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
  private readonly board: Board
  private readonly isClosed: () => boolean
  private readonly logger: WakeLogger | undefined
  private readonly watcher: StageWorkspaceWatcher
  private readonly unsubPost: () => void
  private readonly unsubStage: () => void
  private closed = false

  constructor(options: StageDiscoveryCoordinatorOptions) {
    this.board = options.board
    this.isClosed = options.isClosed
    this.logger = options.logger
    this.watcher = new StageWorkspaceWatcher({
      board: options.board,
      workspaceRoot: options.workspaceRoot,
      ...(options.debounceMs !== undefined ? { debounceMs: options.debounceMs } : {}),
      ...(options.logger !== undefined ? { logger: options.logger } : {}),
      isClosed: () => this.closed || options.isClosed(),
    })
    this.unsubPost = this.board.onPost((message) => {
      if (this.closed || this.isClosed()) return
      try {
        reconcileDonePost(this.board, message)
      } catch (error: unknown) {
        this.logWarn('stage discovery post reconciliation failed', error)
      }
    })
    this.unsubStage = this.board.onStageChange((snapshot) => {
      try {
        this.watcher.noteCommittedSnapshot(snapshot)
      } catch (error: unknown) {
        this.logWarn('stage discovery snapshot notification failed', error)
      }
    })
  }

  private logWarn(context: string, error: unknown): void {
    const detail = error instanceof Error ? error.message : String(error)
    this.logger?.warn(`${context}: ${detail}`)
  }

  private watchMemberByName(memberName: string, context: string): Promise<void> {
    if (this.closed || this.isClosed() || this.board.finished) return Promise.resolve()
    try {
      const member = this.board.member(memberName)
      if (member !== null) {
        return this.watcher.watchMember(member)
      }
    } catch (error: unknown) {
      this.logWarn(`${context} for ${memberName}`, error)
    }
    return Promise.resolve()
  }

  start(): void {
    if (this.closed || this.isClosed() || this.board.finished) return
    this.refreshStageFromDisk()
    this.reconcileOverviewFromDisk()
    try {
      this.watcher.startAllActive()
    } catch (error: unknown) {
      this.logWarn('stage watcher startup failed', error)
    }
  }

  onMemberSpawned(memberName: string): Promise<void> {
    return this.watchMemberByName(memberName, 'stage watcher spawn failed')
  }

  onMemberActivated(memberName: string): void {
    void this.watchMemberByName(memberName, 'stage watcher activation failed')
  }

  onMemberKilled(memberName: string): void {
    try {
      this.watcher.stopMember(memberName)
    } catch (error: unknown) {
      this.logWarn(`stage watcher stop failed for ${memberName}`, error)
    }
  }

  onMemberTurnEnd(memberName: string): void {
    if (this.closed || this.isClosed()) return
    const member = this.board.member(memberName)
    if (member !== null && !member.killed && isNarratorMember(member)) {
      this.reconcileOverviewFromDisk()
    }
  }

  reconcileOverview(view: SwarmOverviewView): void {
    if (this.closed || this.isClosed()) return
    try {
      reconcileOverviewReel(this.board, view)
    } catch (error: unknown) {
      this.logWarn('stage discovery overview reconciliation failed', error)
    }
  }

  onSwarmFinished(): void {
    this.watcher.stopAll()
    this.refreshStageFromDisk()
    this.reconcileOverviewFromDisk()
  }

  close(): void {
    this.closed = true
    this.unsubPost()
    this.unsubStage()
    this.watcher.close()
  }

  private refreshStageFromDisk(): void {
    if (this.closed || this.isClosed()) return
    try {
      this.board.refreshStageReleaseState()
    } catch (error: unknown) {
      this.logWarn('stage discovery disk refresh failed', error)
    }
  }

  private reconcileOverviewFromDisk(): void {
    if (this.closed || this.isClosed()) return
    try {
      const view = this.board.readOverviewView()
      if (view !== null) {
        reconcileOverviewReel(this.board, view)
      }
    } catch (error: unknown) {
      this.logWarn('stage discovery disk overview reconciliation failed', error)
    }
  }
}
