import type { Board } from '@host/board'
import { isNarratorMember, type SwarmOverviewView } from '@shared'
import { reconcileDonePost, reconcileOverviewReel } from './stage-reconcile.ts'
import { StageWorkspaceWatcher } from './stage-watcher.ts'

export interface StageDiscoveryCoordinatorOptions {
  readonly board: Board
  readonly workspaceRoot: string
  readonly debounceMs?: number
  readonly isClosed: () => boolean
}

export class StageDiscoveryCoordinator {
  private readonly board: Board
  private readonly isClosed: () => boolean
  private readonly watcher: StageWorkspaceWatcher
  private readonly unsubPost: () => void
  private readonly unsubStage: () => void
  private closed = false

  constructor(options: StageDiscoveryCoordinatorOptions) {
    this.board = options.board
    this.isClosed = options.isClosed
    this.watcher = new StageWorkspaceWatcher({
      board: options.board,
      workspaceRoot: options.workspaceRoot,
      ...(options.debounceMs !== undefined ? { debounceMs: options.debounceMs } : {}),
      isClosed: () => this.closed || options.isClosed(),
    })
    this.unsubPost = this.board.onPost((message) => {
      if (this.closed || this.isClosed()) return
      reconcileDonePost(this.board, message)
    })
    this.unsubStage = this.board.onStageChange((snapshot) => {
      this.watcher.noteCommittedSnapshot(snapshot)
    })
  }

  start(): void {
    if (this.closed || this.isClosed() || this.board.finished) return
    this.reconcileOverviewFromDisk()
    this.watcher.startAllActive()
  }

  onMemberSpawned(memberName: string): void {
    if (this.closed || this.isClosed() || this.board.finished) return
    const member = this.board.member(memberName)
    if (member !== null) {
      this.watcher.watchMember(member)
    }
  }

  onMemberKilled(memberName: string): void {
    this.watcher.stopMember(memberName)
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
    reconcileOverviewReel(this.board, view)
  }

  onSwarmFinished(): void {
    this.reconcileOverviewFromDisk()
    this.watcher.stopAll()
  }

  close(): void {
    this.closed = true
    this.unsubPost()
    this.unsubStage()
    this.watcher.close()
  }

  private reconcileOverviewFromDisk(): void {
    if (this.closed || this.isClosed()) return
    try {
      const view = this.board.readOverviewView()
      if (view !== null) {
        reconcileOverviewReel(this.board, view)
      }
    } catch {
      return
    }
  }
}
