import { readFileSync } from 'node:fs'
import type { Board } from '@host/board'
import { inspectWorkspaceFile, isPathWithin, isSamePath } from '@host/platform'
import {
  createStageArtifactDedupeKey,
  getRoleCapabilities,
  isCoordinatorMember,
  isExplicitStageArtifact,
  isPassiveWatchStageKind,
  memberWorkspacesOf,
  type DecoratedBoardMessage,
  type ReelFrameView,
  type StageArtifactKind,
  type StageArtifactView,
  type SwarmMemberRecord,
  type SwarmOverviewView,
  type WorkspaceDescriptor,
} from '@shared'
import { memberWorkspaceIdOf } from './stage-action.ts'
import {
  extractStageCandidatesFromPost,
  isLeadingDoneBoardPost,
  tryNormalizeLoopback,
  tryNormalizeRelativeMediaPath,
} from './stage-post-candidates.ts'
import { hasIgnoredStageWatchSegment } from './stage-watch-scan.ts'

export { extractStageCandidatesFromPost, isLeadingDoneBoardPost }

interface ResolvedWorkspaceTarget {
  readonly member: string
  readonly workspaceMode: WorkspaceDescriptor['kind']
  readonly dedupeKey: string
  readonly target: string
  readonly kind: StageArtifactKind
}

function resolvePrimaryMemberWorkspace(
  board: Board,
  member: SwarmMemberRecord | null,
): WorkspaceDescriptor {
  return (
    (member !== null ? memberWorkspacesOf(member)[0] : undefined) ?? {
      kind: 'inherit',
      path: board.workspaceRoot,
      owned: false,
    }
  )
}

function excludeDirsFor(wsPath: string, boardDir: string): readonly string[] {
  if (wsPath.trim().length === 0) return []
  if (isSamePath(wsPath, boardDir) || isPathWithin(boardDir, wsPath)) return []
  return [boardDir]
}

function promoteIfNeeded(
  board: Board,
  knownArtifacts: StageArtifactView[],
  index: number,
  explicit: boolean | undefined,
): void {
  const existing = knownArtifacts[index]!
  if (explicit === true && !isExplicitStageArtifact(existing)) {
    if (board.promoteStageArtifactExplicit(existing.dedupeKey)) {
      knownArtifacts[index] = { ...existing, explicit: true }
    }
  }
}

function commitStageArtifactIfNew(
  board: Board,
  knownArtifacts: StageArtifactView[],
  seenKeys: Set<string>,
  entry: ResolvedWorkspaceTarget & {
    readonly title?: string
    readonly seq: number
    readonly explicit?: boolean
  },
  allowTargetDedupe: boolean,
): void {
  const existingIndex = knownArtifacts.findIndex((item) => item.dedupeKey === entry.dedupeKey)
  if (existingIndex >= 0) {
    promoteIfNeeded(board, knownArtifacts, existingIndex, entry.explicit)
    return
  }
  if (seenKeys.has(entry.dedupeKey)) return
  if (allowTargetDedupe) {
    const matchIndex = knownArtifacts.findIndex(
      (item) => item.target === entry.target && !item.workspaceReleased,
    )
    if (matchIndex >= 0) {
      promoteIfNeeded(board, knownArtifacts, matchIndex, entry.explicit)
      return
    }
  }
  seenKeys.add(entry.dedupeKey)
  const { artifact } = board.upsertStageArtifact({
    source: 'discovery',
    ...(entry.explicit === true ? { explicit: true } : {}),
    member: entry.member,
    workspaceMode: entry.workspaceMode,
    dedupeKey: entry.dedupeKey,
    target: entry.target,
    ...(entry.title !== undefined ? { title: entry.title } : {}),
    kind: entry.kind,
    seq: entry.seq,
  })
  knownArtifacts.push(artifact)
}

function resolveFileTargetInWorkspaces(
  boardDir: string,
  candidates: readonly { readonly memberName: string; readonly ws: WorkspaceDescriptor }[],
  relPath: string,
  kind: StageArtifactKind,
  requireExists: boolean,
): ResolvedWorkspaceTarget | 'escape' | null {
  for (const { memberName, ws } of candidates) {
    const inspected = inspectWorkspaceFile(ws.path, relPath, {
      excludeDirs: excludeDirsFor(ws.path, boardDir),
    })
    if (inspected.kind === 'escape' || inspected.kind === 'excluded') return 'escape'
    if (requireExists) {
      if (inspected.kind !== 'file' || inspected.size <= 0) continue
    } else if (inspected.kind !== 'file' && inspected.kind !== 'missing') {
      continue
    }
    return {
      member: memberName,
      workspaceMode: ws.kind,
      dedupeKey: createStageArtifactDedupeKey(memberWorkspaceIdOf(memberName, ws.kind), relPath),
      target: relPath,
      kind,
    }
  }
  return null
}

function filesDifferFromRoot(
  boardDir: string,
  rootDir: string,
  candidateWsPath: string,
  relPath: string,
): boolean {
  const wsCheck = inspectWorkspaceFile(candidateWsPath, relPath, {
    excludeDirs: excludeDirsFor(candidateWsPath, boardDir),
  })
  if (wsCheck.kind !== 'file' || wsCheck.size <= 0) return false
  const rootCheck = inspectWorkspaceFile(rootDir, relPath, {
    excludeDirs: excludeDirsFor(rootDir, boardDir),
  })
  if (rootCheck.kind !== 'file') return true
  if (wsCheck.size !== rootCheck.size) return true
  if (wsCheck.size <= 1024 * 1024) {
    try {
      return Buffer.compare(readFileSync(wsCheck.path), readFileSync(rootCheck.path)) !== 0
    } catch {
      return true
    }
  }
  return wsCheck.mtimeMs !== rootCheck.mtimeMs
}

function collectNonInheritWorkspaces(
  board: Board,
  cited: SwarmMemberRecord | null,
): readonly { readonly memberName: string; readonly ws: WorkspaceDescriptor }[] {
  const ordered = [
    ...(cited !== null ? [cited] : []),
    ...board
      .allMembers()
      .filter(
        (m) => !m.killed && m.name !== cited?.name && getRoleCapabilities(m).canStageArtifact,
      ),
  ]
  return ordered.flatMap((member) =>
    memberWorkspacesOf(member)
      .filter((ws) => ws.kind !== 'inherit')
      .map((ws) => ({ memberName: member.name, ws })),
  )
}

function resolveReelFrameTarget(
  board: Board,
  frame: ReelFrameView,
  knownArtifacts: readonly StageArtifactView[],
): { readonly resolved: ResolvedWorkspaceTarget; readonly allowTargetDedupe: boolean } | null {
  const citedPost = board.posts().find((post) => post.seq === frame.seq)
  const citedMember = citedPost !== undefined ? board.member(citedPost.agent) : null
  const cited =
    citedMember !== null && getRoleCapabilities(citedMember).canStageArtifact ? citedMember : null
  const ownerName = cited?.name ?? board.coordinator()?.name ?? 'coordinator'

  const loopback = tryNormalizeLoopback(frame.path)
  if (loopback !== null) {
    const ws = resolvePrimaryMemberWorkspace(board, cited)
    return {
      resolved: {
        member: ownerName,
        workspaceMode: ws.kind,
        dedupeKey: createStageArtifactDedupeKey(memberWorkspaceIdOf(ownerName, ws.kind), loopback),
        target: loopback,
        kind: 'localhost',
      },
      allowTargetDedupe: true,
    }
  }

  const normalized = tryNormalizeRelativeMediaPath(frame.path)
  if (normalized === null) return null

  const allowTargetDedupe = cited === null || isCoordinatorMember(cited)
  const inheritCandidate = {
    memberName: ownerName,
    ws: { kind: 'inherit' as const, path: board.workspaceRoot, owned: false },
  }
  const nonInherit = collectNonInheritWorkspaces(board, cited)
  const distinctIsolated = nonInherit.filter((entry) =>
    filesDifferFromRoot(board.dir, board.workspaceRoot, entry.ws.path, normalized.relPath),
  )

  for (const candidates of [distinctIsolated, [inheritCandidate, ...nonInherit]]) {
    const match = resolveFileTargetInWorkspaces(
      board.dir,
      candidates,
      normalized.relPath,
      normalized.kind,
      true,
    )
    if (match === 'escape') return null
    if (match !== null) return { resolved: match, allowTargetDedupe }
  }

  if (allowTargetDedupe) {
    const existing = knownArtifacts.find(
      (item) => item.target === normalized.relPath && !item.workspaceReleased,
    )
    if (existing !== undefined) {
      return {
        resolved: {
          member: existing.member,
          workspaceMode: existing.workspaceMode,
          dedupeKey: existing.dedupeKey,
          target: existing.target,
          kind: existing.kind,
        },
        allowTargetDedupe: true,
      }
    }
  }

  const fallbackMatch = resolveFileTargetInWorkspaces(
    board.dir,
    [{ memberName: ownerName, ws: resolvePrimaryMemberWorkspace(board, cited) }],
    normalized.relPath,
    normalized.kind,
    false,
  )
  return fallbackMatch === 'escape' || fallbackMatch === null
    ? null
    : { resolved: fallbackMatch, allowTargetDedupe }
}

export function reconcileOverviewReel(board: Board, view: SwarmOverviewView): void {
  const frames = view.reel?.frames
  if (frames === undefined || frames.length === 0) return
  const knownArtifacts = [...board.stageSnapshot().artifacts]
  const seenKeys = new Set(knownArtifacts.map((item) => item.dedupeKey))
  for (const frame of frames) {
    const entry = resolveReelFrameTarget(board, frame, knownArtifacts)
    if (entry === null) continue
    commitStageArtifactIfNew(
      board,
      knownArtifacts,
      seenKeys,
      { ...entry.resolved, title: frame.caption, seq: frame.seq, explicit: true },
      entry.allowTargetDedupe,
    )
  }
}

export function reconcileDonePost(board: Board, message: DecoratedBoardMessage): void {
  if (message.agent === 'system' || !isLeadingDoneBoardPost(message.text)) return
  const actor = board.member(message.agent)
  if (actor === null || !getRoleCapabilities(actor).canStageArtifact) return
  const candidates = extractStageCandidatesFromPost(message.text)
  if (candidates.length === 0) return

  const knownArtifacts = [...board.stageSnapshot().artifacts]
  const seenKeys = new Set(knownArtifacts.map((item) => item.dedupeKey))
  const actorWorkspaces = memberWorkspacesOf(actor)
  const fallbackWs = resolvePrimaryMemberWorkspace(board, actor)
  const actorIsCoordinator = isCoordinatorMember(actor)

  for (const candidate of candidates) {
    const loopback = tryNormalizeLoopback(candidate.rawTarget)
    if (loopback !== null) {
      commitStageArtifactIfNew(
        board,
        knownArtifacts,
        seenKeys,
        {
          member: actor.name,
          workspaceMode: fallbackWs.kind,
          dedupeKey: createStageArtifactDedupeKey(
            memberWorkspaceIdOf(actor.name, fallbackWs.kind),
            loopback,
          ),
          target: loopback,
          kind: 'localhost',
          ...(candidate.title !== undefined ? { title: candidate.title } : {}),
          seq: message.seq,
        },
        true,
      )
      continue
    }

    const normalized = tryNormalizeRelativeMediaPath(candidate.rawTarget)
    if (
      normalized === null ||
      !isPassiveWatchStageKind(normalized.kind) ||
      hasIgnoredStageWatchSegment(normalized.relPath)
    ) {
      continue
    }
    const workspaceList = (actorWorkspaces.length > 0 ? actorWorkspaces : [fallbackWs]).map(
      (ws) => ({ memberName: actor.name, ws }),
    )
    const matched = resolveFileTargetInWorkspaces(
      board.dir,
      workspaceList,
      normalized.relPath,
      normalized.kind,
      true,
    )
    if (matched === 'escape' || matched === null) continue
    const allowTargetDedupe =
      actorIsCoordinator &&
      knownArtifacts.some(
        (item) =>
          item.target === matched.target &&
          !item.workspaceReleased &&
          (item.workspaceMode === 'inherit' || board.member(item.member)?.killed === true),
      )
    commitStageArtifactIfNew(
      board,
      knownArtifacts,
      seenKeys,
      {
        ...matched,
        ...(candidate.title !== undefined ? { title: candidate.title } : {}),
        seq: message.seq,
      },
      allowTargetDedupe,
    )
  }
}
