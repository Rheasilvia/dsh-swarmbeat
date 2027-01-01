import { Board } from '@host/board'
import {
  detectBoardFormat,
  hasPersistedBoardData,
  isBoardStorageError,
  readBoardFilesStamp,
  type BoardFormatPolicy,
} from '@host/persistence'

const MAX_COLD_BOARD_CACHE_ENTRIES = 4

interface ColdBoardCacheEntry {
  readonly swarmId: string
  readonly fallbackWorkspaceRoot: string
  readonly stamp: string
  readonly board: Board
}

export class ColdBoardCache {
  private readonly entries = new Map<string, ColdBoardCacheEntry>()
  private readonly maxEntries: number

  constructor(maxEntries = MAX_COLD_BOARD_CACHE_ENTRIES) {
    this.maxEntries = Math.max(1, Math.trunc(maxEntries))
  }

  getOrLoad(input: {
    readonly dir: string
    readonly swarmId: string
    readonly fallbackWorkspaceRoot?: string
    readonly formatPolicy?: BoardFormatPolicy
  }): Board {
    try {
      detectBoardFormat(input.dir, input.formatPolicy)
    } catch (error) {
      this.delete(input.dir)
      throw error
    }
    const fallbackKey = input.fallbackWorkspaceRoot ?? ''
    const stamp = readBoardFilesStamp(input.dir)
    const existing = this.entries.get(input.dir)
    if (existing !== undefined) {
      if (
        existing.swarmId === input.swarmId &&
        existing.fallbackWorkspaceRoot === fallbackKey &&
        existing.stamp === stamp
      ) {
        existing.board.refreshAcceptance()
        this.entries.delete(input.dir)
        this.entries.set(input.dir, existing)
        return existing.board
      }
      this.entries.delete(input.dir)
      existing.board.close()
    }

    const board = new Board({
      dir: input.dir,
      swarmId: input.swarmId,
      readOnly: true,
      ...(input.fallbackWorkspaceRoot !== undefined
        ? { fallbackWorkspaceRoot: input.fallbackWorkspaceRoot }
        : {}),
      ...(input.formatPolicy !== undefined ? { formatPolicy: input.formatPolicy } : {}),
    })
    if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value
      if (oldestKey !== undefined) {
        const oldest = this.entries.get(oldestKey)
        this.entries.delete(oldestKey)
        oldest?.board.close()
      }
    }
    this.entries.set(input.dir, {
      swarmId: input.swarmId,
      fallbackWorkspaceRoot: fallbackKey,
      stamp,
      board,
    })
    return board
  }

  delete(dir: string): void {
    const existing = this.entries.get(dir)
    if (existing === undefined) return
    this.entries.delete(dir)
    existing.board.close()
  }

  deleteBySwarmId(swarmId: string): void {
    for (const [dir, entry] of [...this.entries.entries()]) {
      if (entry.swarmId === swarmId) {
        this.entries.delete(dir)
        entry.board.close()
      }
    }
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      entry.board.close()
    }
    this.entries.clear()
  }

  loadIfPersisted(input: {
    readonly dir: string
    readonly swarmId: string
    readonly fallbackWorkspaceRoot?: string
    readonly formatPolicy?: BoardFormatPolicy
  }): Board | null {
    if (!hasPersistedBoardData(input.dir)) {
      this.delete(input.dir)
      return null
    }
    try {
      return this.getOrLoad(input)
    } catch (error) {
      if (isBoardStorageError(error)) this.delete(input.dir)
      throw error
    }
  }
}
