import { join } from 'node:path'
import { ChannelRegistry } from './channels.ts'
import { BoardEventsLog } from './events-log.ts'
import { RequestIdIndex } from './idempotency.ts'
import { BoardLog } from './log.ts'
import type { BoardRateLimiter } from './rate-limiter.ts'
import { sharedRateLimiter } from './rate-limiter.ts'
import { BoardReceiptStore } from './receipts.ts'
import { BoardRoster } from './roster.ts'
import { resolveBoardWorkspaceRoot } from './roster-hydration.ts'
import { BoardStageStore } from './stage.ts'
import { BoardTaskStore } from './tasks.ts'
import type { BoardOptions } from './types.ts'
import { BoardWriterLease } from './writer-lock.ts'
import type { StageSnapshot } from '@shared'

export interface MountedBoardParts {
  readonly workspaceRoot: string
  readonly writerLease: BoardWriterLease | null
  readonly rateLimiter: BoardRateLimiter
  readonly log: BoardLog
  readonly requestIds: RequestIdIndex
  readonly receipts: BoardReceiptStore
  readonly roster: BoardRoster
  readonly channelRegistry: ChannelRegistry
  readonly stageStore: BoardStageStore
  readonly events: BoardEventsLog
  readonly tasks: BoardTaskStore
}

export function mountBoardParts(params: {
  readonly dir: string
  readonly swarmId: string
  readonly options: BoardOptions
  readonly readOnly: boolean
  readonly emitChange: () => void
  readonly emitStage: (snapshot: StageSnapshot) => void
}): MountedBoardParts {
  const { dir, swarmId, options, readOnly, emitChange, emitStage } = params
  const boardFile = join(dir, 'board.jsonl')
  const membersFile = join(dir, 'members.json')
  const runtimeFile = join(dir, 'runtime.json')
  const stageFile = join(dir, 'stage.json')
  const writerLease = readOnly ? null : BoardWriterLease.acquire(dir)
  try {
    const workspaceRoot = resolveBoardWorkspaceRoot(
      runtimeFile,
      options.workspaceRoot,
      options.fallbackWorkspaceRoot,
      readOnly,
    )
    const rateLimiter = options.rateLimiter ?? sharedRateLimiter()
    const recoverOnMount = !readOnly && options.recoverOnMount !== false
    const log = new BoardLog(boardFile, { readOnly, writerLease })
    const requestIds = new RequestIdIndex(log.records)
    const receipts = new BoardReceiptStore(dir, { readOnly })
    const roster = new BoardRoster({
      swarmId,
      workspaceRoot,
      membersFile,
      runtimeFile,
      recoverOnMount,
      ...(options.liveMemberStates !== undefined
        ? { liveMemberStates: options.liveMemberStates }
        : {}),
      onChange: emitChange,
    })
    const channelRegistry = new ChannelRegistry({ log, roster, onChange: emitChange })
    const events = new BoardEventsLog(dir, { readOnly })
    const tasks = new BoardTaskStore({
      swarmId,
      dir,
      readOnly,
      events,
      getHead: () => log.head,
      onChange: emitChange,
    })
    const stageStore = new BoardStageStore({
      swarmId,
      stageFile,
      workspaceRoot,
      boardDir: dir,
      readOnly,
      getHead: () => log.head,
      getMembersMap: () => roster.membersMap,
      onStage: emitStage,
      events,
    })
    return {
      workspaceRoot,
      writerLease,
      rateLimiter,
      log,
      requestIds,
      receipts,
      roster,
      channelRegistry,
      stageStore,
      events,
      tasks,
    }
  } catch (error) {
    writerLease?.release()
    throw error
  }
}
