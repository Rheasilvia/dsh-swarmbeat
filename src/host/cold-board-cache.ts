import { statSync } from 'node:fs'
import { join } from 'node:path'
import { Board } from '@host/board'

const MAX_COLD_BOARD_CACHE_ENTRIES = 4
const STAMP_FILES = [
  'board.jsonl',
  'members.json',
  'runtime.json',
  'stage.json',
  'tasks.json',
] as const

interface ColdBoardCacheEntry {
  readonly swarmId: string
  readonly fallbackWorkspaceRoot: string
  readonly stamp: readonly string[]
  readonly board: Board
}

function statSignature(filePath: string): string {
  try {
    const st = statSync(filePath)
    return `${String(st.mtimeMs)}:${String(st.size)}`
  } catch {
    return 'missing'
  }
}

function readBoardFileStamp(dir: string): readonly string[] {
  return STAMP_FILES.map((fileName) => statSignature(join(dir, fileName)))
}

function stampsEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  for (let idx = 0; idx < left.length; idx += 1) {
    if (left[idx] !== right[idx]) return false
  }
  return true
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
  }): Board {
    const fallbackKey = input.fallbackWorkspaceRoot ?? ''
    const stamp = readBoardFileStamp(input.dir)
    const existing = this.entries.get(input.dir)
    if (existing !== undefined) {
      if (
        existing.swarmId === input.swarmId &&
        existing.fallbackWorkspaceRoot === fallbackKey &&
        stampsEqual(existing.stamp, stamp)
      ) {
        existing.board.refreshReadOnlyAcceptance()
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
}
