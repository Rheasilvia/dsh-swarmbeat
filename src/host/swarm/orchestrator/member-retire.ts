import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { z } from 'zod'
import type { Board } from '@host/board'
import { cleanGitEnv } from '@host/workspace'
import {
  deriveMemberState,
  isCoordinatorMember,
  memberWorkspacesOf,
  type SwarmMemberRecord,
} from '@shared'
import type { SwarmAgentAdapter } from '../adapter.ts'

export const SwarmRetireArgsSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .transform((value) => value.replace(/^@/u, '').toLowerCase()),
  reason: z.string().trim().max(500).optional(),
})

export type SwarmRetireArgs = z.infer<typeof SwarmRetireArgsSchema>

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

function hasUnmergedCopyDiff(
  wsPath: string,
  rootPath: string,
  skipNames: ReadonlySet<string>,
): boolean {
  const stack: string[] = ['']
  while (stack.length > 0) {
    const rel = stack.pop()!
    const current = rel.length > 0 ? join(wsPath, rel) : wsPath
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (skipNames.has(entry.name)) continue
      const nextRel = rel.length > 0 ? join(rel, entry.name) : entry.name
      const wsEntry = join(wsPath, nextRel)
      const rootEntry = join(rootPath, nextRel)
      if (entry.isDirectory()) {
        if (!existsSync(rootEntry)) return true
        stack.push(nextRel)
      } else if (entry.isFile()) {
        if (!existsSync(rootEntry)) return true
        if (!readFileSync(wsEntry).equals(readFileSync(rootEntry))) return true
      }
    }
  }
  return false
}

function hasDirtyOwnedWorkspace(member: SwarmMemberRecord, board: Board): string | null {
  const skipNames = new Set(['.git', 'node_modules', '.agy-swarm', basename(board.dir)])
  for (const ws of memberWorkspacesOf(member)) {
    if (!ws.owned || ws.kind === 'inherit') continue
    if (!existsSync(ws.path)) continue
    if (existsSync(join(ws.path, '.git'))) {
      const env = cleanGitEnv()
      try {
        const status = execFileSync('git', ['status', '--porcelain'], {
          cwd: ws.path,
          env,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim()
        if (status.length > 0) {
          return `member @${member.name} has uncommitted or unmerged changes in owned ${ws.kind} workspace (${ws.path}); hand off or merge before retiring`
        }
        const stash = execFileSync('git', ['stash', 'list'], {
          cwd: ws.path,
          env,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim()
        if (stash.length > 0) {
          return `member @${member.name} has stashed changes in owned ${ws.kind} workspace (${ws.path}); hand off or merge before retiring`
        }
        const wsHead = execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: ws.path,
          env,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim()
        if (board.workspaceRoot.length > 0 && existsSync(join(board.workspaceRoot, '.git'))) {
          const anc = spawnSync('git', ['merge-base', '--is-ancestor', wsHead, 'HEAD'], {
            cwd: board.workspaceRoot,
            env,
            stdio: 'ignore',
          })
          if (anc.status !== 0) {
            return `member @${member.name} has unmerged local commits in owned ${ws.kind} workspace (${ws.path}); merge or hand off before retiring`
          }
        } else {
          const ahead = spawnSync('git', ['rev-list', '--count', '@{u}..HEAD'], {
            cwd: ws.path,
            env,
            encoding: 'utf8',
          })
          if (ahead.status !== 0 || Number(ahead.stdout.trim()) > 0) {
            return `member @${member.name} has unmerged local commits in owned ${ws.kind} workspace (${ws.path}); merge or hand off before retiring`
          }
        }
      } catch {
        return `cannot confirm owned workspace ${ws.path} for @${member.name} is clean before retiring`
      }
    } else if (
      board.workspaceRoot.length > 0 &&
      hasUnmergedCopyDiff(ws.path, board.workspaceRoot, skipNames)
    ) {
      return `member @${member.name} has uncommitted or unmerged changes in owned ${ws.kind} workspace (${ws.path}); hand off or merge before retiring`
    }
  }
  return null
}

export class MemberRetireCoordinator {
  private readonly busy = new Set<string>()

  isRetiring(name: string): boolean {
    return this.busy.has(name.toLowerCase())
  }

  async execute(
    deps: {
      readonly board: Board
      readonly adapter: SwarmAgentAdapter
      readonly isClosed: () => boolean
      readonly stopMonitorTimer: (name: string) => void
      readonly onRetired: () => void
    },
    actor: SwarmMemberRecord,
    input: SwarmRetireArgs,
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
    if (this.busy.has(lower)) {
      throw new Error(`retirement for @${target.name} is already in progress`)
    }
    this.busy.add(lower)
    try {
      const state = deriveMemberState(target)
      if (state === 'working' || deps.adapter.memberTurn?.(target) != null) {
        throw new Error(
          `member @${target.name} still has an active turn; wait for it to park before retiring`,
        )
      }
      if (target.manual_pause) {
        throw new Error(
          `member @${target.name} is manually paused (${target.manual_pause.state}); resolve pause before retiring`,
        )
      }
      if (deps.adapter.isMemberStopped !== undefined) {
        const stopped = await deps.adapter.isMemberStopped(target, {
          id: `retire-${target.name}`,
          session: target.dsh_session_id ?? target.conversation_id ?? target.name,
          turn: 0,
          state: 'stopping',
          brief: '',
        })
        if (!stopped) {
          throw new Error(
            `cannot confirm member @${target.name} is stopped; seat and files were preserved`,
          )
        }
      }
      if (deps.isClosed() || deps.board.finished) {
        throw new Error('cannot retire members on a closed or finished swarm')
      }
      const latest = deps.board.member(target.name)
      if (latest === null || latest.killed || latest.retired === true) {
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
      const dirtyWorkspaceError = hasDirtyOwnedWorkspace(target, deps.board)
      if (dirtyWorkspaceError !== null) {
        throw new Error(dirtyWorkspaceError)
      }
      const retiredAt = new Date().toISOString()
      const retiredSeq = deps.board.head
      deps.stopMonitorTimer(target.name)
      deps.board.transitionMember(target.name, {
        type: 'retire',
        retiredAt,
        retiredSeq,
      })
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
      this.busy.delete(lower)
    }
  }
}
