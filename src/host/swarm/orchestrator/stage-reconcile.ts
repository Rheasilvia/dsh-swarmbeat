import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Board } from '@host/board'
import {
  createStageArtifactDedupeKey,
  getRoleCapabilities,
  inferStageArtifactKind,
  isAllowedStageLoopbackUrl,
  isCoordinatorMember,
  memberWorkspacesOf,
  normalizeStageLoopbackUrl,
  normalizeStageRelativePath,
  type DecoratedBoardMessage,
  type ReelFrameView,
  type StageArtifactKind,
  type StageArtifactView,
  type SwarmMemberRecord,
  type SwarmOverviewView,
  type WorkspaceDescriptor,
} from '@shared'
import { checkWorkspaceFileContainment, memberWorkspaceIdOf, tryStat } from './stage-action.ts'

interface ExtractedStageCandidate {
  readonly rawTarget: string
  readonly title?: string
}

interface ResolvedWorkspaceTarget {
  readonly member: string
  readonly workspaceMode: WorkspaceDescriptor['kind']
  readonly dedupeKey: string
  readonly target: string
  readonly kind: StageArtifactKind
}

const OUTER_WRAPPERS = new Map<string, string>([
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
  ['<', '>'],
  ['"', '"'],
  ["'", "'"],
  ['`', '`'],
])

const UNMATCHED_CLOSERS = new Map<string, string>([
  [')', '('],
  [']', '['],
  ['}', '{'],
  ['>', '<'],
])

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

function commitStageArtifactIfNew(
  board: Board,
  artifacts: readonly StageArtifactView[],
  seenKeys: Set<string>,
  entry: ResolvedWorkspaceTarget & { readonly title?: string; readonly seq: number },
  allowTargetDedupe: boolean,
): void {
  if (seenKeys.has(entry.dedupeKey)) return
  if (
    allowTargetDedupe &&
    artifacts.some((item) => item.target === entry.target && !item.workspaceReleased)
  ) {
    return
  }
  seenKeys.add(entry.dedupeKey)
  board.upsertStageArtifact({
    member: entry.member,
    workspaceMode: entry.workspaceMode,
    dedupeKey: entry.dedupeKey,
    target: entry.target,
    ...(entry.title !== undefined ? { title: entry.title } : {}),
    kind: entry.kind,
    seq: entry.seq,
  })
}

export function isLeadingDoneBoardPost(text: string): boolean {
  const firstLine = (text.replace(/\r\n/gu, '\n').split('\n')[0] ?? '').trimStart()
  return /^(?:@[#a-zA-Z0-9][a-zA-Z0-9_-]*\s+)*\[done\](?=\s|$|[:.,;!?])/iu.test(firstLine)
}

function cleanBareCandidateToken(rawToken: string): string {
  let token = rawToken.trim()
  while (token.length >= 2 && OUTER_WRAPPERS.get(token[0]!) === token[token.length - 1]) {
    token = token.slice(1, -1).trim()
  }
  token = token.replace(/^[("'<[]+/u, '').replace(/[.,;:!?'"`]+$/u, '')
  while (token.length > 0) {
    const opener = UNMATCHED_CLOSERS.get(token[token.length - 1]!)
    if (opener === undefined || token.includes(opener)) break
    token = token.slice(0, -1).replace(/[.,;:!?'"`]+$/u, '')
  }
  return token
}

export function extractStageCandidatesFromPost(text: string): readonly ExtractedStageCandidate[] {
  const candidates: ExtractedStageCandidate[] = []
  let remaining = text.replace(
    /\[([^\]\n]+)\]\(([^)\s]+)\)/gu,
    (_full, label: string, href: string) => {
      const rawTarget = cleanBareCandidateToken(href)
      const cleanedLabel = label.trim()
      if (rawTarget.length > 0) {
        candidates.push({
          rawTarget,
          ...(cleanedLabel.length > 0 && cleanedLabel !== rawTarget ? { title: cleanedLabel } : {}),
        })
      }
      return ' '
    },
  )
  remaining = remaining.replace(/`([^`\n]+)`/gu, (_full, inner: string) => {
    const trimmed = inner.trim()
    if (trimmed.length > 0 && !/\s/u.test(trimmed)) {
      candidates.push({ rawTarget: cleanBareCandidateToken(trimmed) })
    }
    return ' '
  })
  for (const part of remaining.split(/\s+/u)) {
    const cleaned = cleanBareCandidateToken(part)
    if (cleaned.length > 0) candidates.push({ rawTarget: cleaned })
  }
  return candidates
}

function tryNormalizeLoopback(rawTarget: string): string | null {
  return isAllowedStageLoopbackUrl(rawTarget) ? normalizeStageLoopbackUrl(rawTarget) : null
}

function tryNormalizeRelativeMediaPath(
  rawTarget: string,
): { readonly relPath: string; readonly kind: StageArtifactKind } | null {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(rawTarget)) return null
  try {
    const relPath = normalizeStageRelativePath(rawTarget)
    const kind = inferStageArtifactKind(relPath, false)
    return kind !== null && kind !== 'localhost' ? { relPath, kind } : null
  } catch {
    return null
  }
}

function resolveFileTargetInWorkspaces(
  candidates: readonly { readonly memberName: string; readonly ws: WorkspaceDescriptor }[],
  relPath: string,
  kind: StageArtifactKind,
  requireExists: boolean,
): ResolvedWorkspaceTarget | 'escape' | null {
  for (const { memberName, ws } of candidates) {
    const check = checkWorkspaceFileContainment(ws.path, relPath, requireExists)
    if (check === 'escape') return 'escape'
    if (check === 'ok') {
      return {
        member: memberName,
        workspaceMode: ws.kind,
        dedupeKey: createStageArtifactDedupeKey(memberWorkspaceIdOf(memberName, ws.kind), relPath),
        target: relPath,
        kind,
      }
    }
  }
  return null
}

function filesDifferFromRoot(rootDir: string, candidateWsPath: string, relPath: string): boolean {
  const rootStat = tryStat(resolve(rootDir, relPath))
  if (rootStat === null || !rootStat.isFile()) return true
  const wsFile = resolve(candidateWsPath, relPath)
  const wsStat = tryStat(wsFile)
  if (wsStat === null || !wsStat.isFile()) return false
  if (wsStat.size !== rootStat.size) return true
  if (wsStat.size <= 1024 * 1024) {
    try {
      return Buffer.compare(readFileSync(wsFile), readFileSync(resolve(rootDir, relPath))) !== 0
    } catch {
      return true
    }
  }
  return wsStat.mtimeMs !== rootStat.mtimeMs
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
  artifacts: readonly StageArtifactView[],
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
    filesDifferFromRoot(board.workspaceRoot, entry.ws.path, normalized.relPath),
  )

  for (const candidates of [distinctIsolated, [inheritCandidate, ...nonInherit]]) {
    const match = resolveFileTargetInWorkspaces(
      candidates,
      normalized.relPath,
      normalized.kind,
      true,
    )
    if (match === 'escape') return null
    if (match !== null) return { resolved: match, allowTargetDedupe }
  }

  if (
    allowTargetDedupe &&
    artifacts.some((item) => item.target === normalized.relPath && !item.workspaceReleased)
  ) {
    return null
  }

  const fallbackMatch = resolveFileTargetInWorkspaces(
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
  const snapshot = board.stageSnapshot()
  const seenKeys = new Set(snapshot.artifacts.map((item) => item.dedupeKey))
  for (const frame of frames) {
    const entry = resolveReelFrameTarget(board, frame, snapshot.artifacts)
    if (entry === null) continue
    commitStageArtifactIfNew(
      board,
      snapshot.artifacts,
      seenKeys,
      { ...entry.resolved, title: frame.caption, seq: frame.seq },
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

  const snapshot = board.stageSnapshot()
  const seenKeys = new Set(snapshot.artifacts.map((item) => item.dedupeKey))
  const actorWorkspaces = memberWorkspacesOf(actor)
  const fallbackWs = resolvePrimaryMemberWorkspace(board, actor)
  const actorIsCoordinator = isCoordinatorMember(actor)

  for (const candidate of candidates) {
    const loopback = tryNormalizeLoopback(candidate.rawTarget)
    if (loopback !== null) {
      commitStageArtifactIfNew(
        board,
        snapshot.artifacts,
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
    if (normalized === null) continue
    const workspaceList = (actorWorkspaces.length > 0 ? actorWorkspaces : [fallbackWs]).map(
      (ws) => ({ memberName: actor.name, ws }),
    )
    const matched = resolveFileTargetInWorkspaces(
      workspaceList,
      normalized.relPath,
      normalized.kind,
      true,
    )
    if (matched === 'escape' || matched === null) continue
    const allowTargetDedupe =
      actorIsCoordinator &&
      snapshot.artifacts.some(
        (item) =>
          item.target === matched.target &&
          !item.workspaceReleased &&
          (item.workspaceMode === 'inherit' || board.member(item.member)?.killed === true),
      )
    commitStageArtifactIfNew(
      board,
      snapshot.artifacts,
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
