import { stageWorkspaceOrigin, type Board } from '@host/board'
import { excludeDirsForRoot, inspectWorkspaceFile } from '@host/platform'
import {
  createStageArtifactDedupeKey,
  getRoleCapabilities,
  isCoordinatorMember,
  isExplicitStageArtifact,
  isPassiveIgnoredStageTarget,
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
import { loopbackWorkspaceId } from './action.ts'
import {
  extractStageCandidatesFromPost,
  isLeadingDoneBoardPost,
  tryNormalizeLoopback,
  tryNormalizeRelativeMediaPath,
} from './candidates.ts'
import { hasIgnoredStageWatchSegment } from './scanner.ts'

export { extractStageCandidatesFromPost, isLeadingDoneBoardPost }

interface ResolvedWorkspaceTarget extends Pick<
  StageArtifactView,
  'workspaceId' | 'workspaceIdentity'
> {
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
  entry: ResolvedWorkspaceTarget & {
    readonly title?: string
    readonly seq: number
    readonly explicit?: boolean
  },
): void {
  const existingIndex = knownArtifacts.findIndex((item) => item.dedupeKey === entry.dedupeKey)
  if (existingIndex >= 0) {
    promoteIfNeeded(board, knownArtifacts, existingIndex, entry.explicit)
    return
  }
  if (entry.kind === 'localhost') {
    const matchIndex = knownArtifacts.findIndex((item) => item.target === entry.target)
    if (matchIndex >= 0) {
      promoteIfNeeded(board, knownArtifacts, matchIndex, entry.explicit)
      return
    }
  }
  const { artifact } = board.upsertStageArtifact({
    source: 'discovery',
    ...(entry.explicit === true ? { explicit: true } : {}),
    member: entry.member,
    workspaceMode: entry.workspaceMode,
    workspaceId: entry.workspaceId,
    workspaceIdentity: entry.workspaceIdentity,
    dedupeKey: entry.dedupeKey,
    target: entry.target,
    ...(entry.title !== undefined ? { title: entry.title } : {}),
    kind: entry.kind,
    seq: entry.seq,
  })
  knownArtifacts.push(artifact)
}

function resolveFileTargetInWorkspaces(
  board: Board,
  candidates: readonly { readonly memberName: string; readonly ws: WorkspaceDescriptor }[],
  relPath: string,
  kind: StageArtifactKind,
): ResolvedWorkspaceTarget | null {
  let match: ResolvedWorkspaceTarget | null = null
  for (const { memberName, ws } of candidates) {
    const inspected = inspectWorkspaceFile(ws.path, relPath, {
      excludeDirs: excludeDirsForRoot(ws.path, board.dir),
    })
    if (inspected.kind === 'escape' || inspected.kind === 'excluded') return null
    if (inspected.kind !== 'file' || inspected.size <= 0) continue
    const origin = stageWorkspaceOrigin(ws, board.workspaceRoot)
    if (origin === null || match !== null) return null
    match = {
      ...origin,
      member: memberName,
      workspaceMode: ws.kind,
      dedupeKey: createStageArtifactDedupeKey(origin.workspaceId, relPath),
      target: relPath,
      kind,
    }
  }
  return match
}

function resolveReelFrameTarget(
  board: Board,
  frame: ReelFrameView,
): ResolvedWorkspaceTarget | null {
  const citedPost = board.posts().find((post) => post.seq === frame.seq)
  const citedMember = citedPost !== undefined ? board.member(citedPost.agent) : null
  const cited =
    citedMember !== null && getRoleCapabilities(citedMember).canStageArtifact ? citedMember : null
  if (cited?.killed === true) return null
  const ownerName = cited?.name ?? board.coordinator()?.name ?? 'coordinator'

  const loopback = tryNormalizeLoopback(frame.path)
  if (loopback !== null) {
    const ws = resolvePrimaryMemberWorkspace(board, cited)
    return {
      member: ownerName,
      workspaceMode: ws.kind,
      dedupeKey: createStageArtifactDedupeKey(loopbackWorkspaceId(ownerName, ws.kind), loopback),
      target: loopback,
      kind: 'localhost',
    }
  }

  const normalized = tryNormalizeRelativeMediaPath(frame.path)
  if (normalized === null) return null

  const candidates =
    cited !== null && !isCoordinatorMember(cited)
      ? memberWorkspacesOf(cited).map((ws) => ({ memberName: cited.name, ws }))
      : [
          {
            memberName: ownerName,
            ws: { kind: 'inherit' as const, path: board.workspaceRoot, owned: false },
          },
          ...board
            .allMembers()
            .filter((member) => !member.killed && getRoleCapabilities(member).canStageArtifact)
            .flatMap((member) =>
              memberWorkspacesOf(member)
                .filter((ws) => ws.kind !== 'inherit')
                .map((ws) => ({ memberName: member.name, ws })),
            ),
        ]
  return resolveFileTargetInWorkspaces(board, candidates, normalized.relPath, normalized.kind)
}

export function reconcileOverviewReel(board: Board, view: SwarmOverviewView): void {
  const frames = view.reel?.frames
  if (frames === undefined || frames.length === 0) return
  const knownArtifacts = [...board.stageSnapshot().artifacts]
  for (const frame of frames) {
    const entry = resolveReelFrameTarget(board, frame)
    if (entry === null) continue
    commitStageArtifactIfNew(board, knownArtifacts, {
      ...entry,
      title: frame.caption,
      seq: frame.seq,
      explicit: true,
    })
  }
}

export function reconcileDonePost(board: Board, message: DecoratedBoardMessage): void {
  if (message.agent === 'system' || !isLeadingDoneBoardPost(message.text)) return
  const actor = board.member(message.agent)
  if (actor === null || !getRoleCapabilities(actor).canStageArtifact) return
  const candidates = extractStageCandidatesFromPost(message.text)
  if (candidates.length === 0) return

  const knownArtifacts = [...board.stageSnapshot().artifacts]
  const actorWorkspaces = memberWorkspacesOf(actor)
  const fallbackWs = resolvePrimaryMemberWorkspace(board, actor)

  for (const candidate of candidates) {
    const loopback = tryNormalizeLoopback(candidate.rawTarget)
    if (loopback !== null) {
      commitStageArtifactIfNew(board, knownArtifacts, {
        member: actor.name,
        workspaceMode: fallbackWs.kind,
        dedupeKey: createStageArtifactDedupeKey(
          loopbackWorkspaceId(actor.name, fallbackWs.kind),
          loopback,
        ),
        target: loopback,
        kind: 'localhost',
        ...(candidate.title !== undefined ? { title: candidate.title } : {}),
        seq: message.seq,
      })
      continue
    }

    const normalized = tryNormalizeRelativeMediaPath(candidate.rawTarget)
    if (
      normalized === null ||
      !isPassiveWatchStageKind(normalized.kind) ||
      hasIgnoredStageWatchSegment(normalized.relPath) ||
      isPassiveIgnoredStageTarget(normalized.relPath)
    ) {
      continue
    }
    const workspaceList = (actorWorkspaces.length > 0 ? actorWorkspaces : [fallbackWs]).map(
      (ws) => ({ memberName: actor.name, ws }),
    )
    const matched = resolveFileTargetInWorkspaces(
      board,
      workspaceList,
      normalized.relPath,
      normalized.kind,
    )
    if (matched === null) continue
    commitStageArtifactIfNew(board, knownArtifacts, {
      ...matched,
      ...(candidate.title !== undefined ? { title: candidate.title } : {}),
      seq: message.seq,
    })
  }
}
