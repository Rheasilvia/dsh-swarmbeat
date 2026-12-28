import { createHash } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { isExistingDirectory, isSamePath } from '@host/platform'
import {
  createStageArtifactDedupeKey,
  memberWorkspacesOf,
  type StageArtifactView,
  type SwarmMemberRecord,
  type WorkspaceDescriptor,
} from '@shared'

type StageOwner = Pick<SwarmMemberRecord, 'workspace' | 'workspaces' | 'killed'>
type OriginRef = Pick<StageArtifactView, 'workspaceMode' | 'workspaceId' | 'workspaceIdentity'>

export interface StageOrigin {
  readonly workspaceId: string
  readonly workspaceIdentity?: string
}

export function stageWorkspaceOrigin(
  ws: WorkspaceDescriptor,
  workspaceRoot: string,
): StageOrigin | null {
  if (ws.kind === 'inherit')
    return isSamePath(ws.path, workspaceRoot) ? { workspaceId: 'inherit' } : null
  if (ws.id !== undefined && (!ws.id.trim() || ws.id.toLowerCase() === 'inherit')) return null
  if (!isAbsolute(ws.path)) return null
  try {
    const stats = lstatSync(ws.path, { bigint: true })
    if (!stats.isDirectory()) return null
    const identity = createHash('sha256')
      .update(realpathSync.native(ws.path))
      .update(`\0${String(stats.dev)}:${String(stats.ino)}:${String(stats.birthtimeNs)}`)
      .digest('hex')
    return { workspaceId: ws.id ?? `legacy-${identity}`, workspaceIdentity: identity }
  } catch {
    return null
  }
}

export function resolveStageOrigin(
  ref: OriginRef,
  workspaceRoot: string,
  owner: StageOwner | null | undefined,
): (StageOrigin & { readonly root: string }) | null {
  if (ref.workspaceMode === 'inherit') {
    return isExistingDirectory(workspaceRoot) && (ref.workspaceId ?? 'inherit') === 'inherit'
      ? { root: workspaceRoot, workspaceId: 'inherit' }
      : null
  }
  if (!owner || owner.killed) return null
  const roots = memberWorkspacesOf(owner).filter((ws) => ws.kind === ref.workspaceMode)
  if (
    ref.workspaceId === undefined &&
    (ref.workspaceIdentity !== undefined || roots.length !== 1 || roots[0]!.id !== undefined)
  ) {
    return null
  }
  const matches = roots.filter((ws) =>
    ref.workspaceId === undefined
      ? true
      : (ws.id ?? stageWorkspaceOrigin(ws, workspaceRoot)?.workspaceId) === ref.workspaceId,
  )
  if (matches.length !== 1) return null
  const ws = matches[0]!
  const origin = stageWorkspaceOrigin(ws, workspaceRoot)
  if (
    !origin ||
    (ref.workspaceId !== undefined && ref.workspaceIdentity !== origin.workspaceIdentity)
  ) {
    return null
  }
  return { ...origin, root: ws.path }
}

export function pinLegacyStageOrigin(
  item: StageArtifactView,
  owner: StageOwner | undefined,
): StageArtifactView {
  if (
    item.workspaceId !== undefined ||
    item.workspaceMode === 'inherit' ||
    item.kind === 'localhost'
  ) {
    return item
  }
  const origin = resolveStageOrigin(item, '', owner)
  if (!origin) return item
  return {
    ...item,
    workspaceId: origin.workspaceId,
    workspaceIdentity: origin.workspaceIdentity,
    dedupeKey: createStageArtifactDedupeKey(origin.workspaceId, item.target),
  }
}

export function validateStageOrigin(
  item: OriginRef & Pick<StageArtifactView, 'target' | 'dedupeKey'>,
  workspaceRoot: string,
  owner: StageOwner | undefined,
  previous: StageArtifactView | undefined,
): void {
  if (
    previous?.workspaceIdentity !== undefined &&
    (previous.workspaceId !== item.workspaceId ||
      previous.workspaceIdentity !== item.workspaceIdentity ||
      previous.workspaceMode !== item.workspaceMode)
  ) {
    throw new Error('stage_artifact workspace origin changed')
  }
  if (item.workspaceId === undefined) return
  const origin = resolveStageOrigin(item, workspaceRoot, owner)
  if (!origin || createStageArtifactDedupeKey(origin.workspaceId, item.target) !== item.dedupeKey) {
    throw new Error('stage_artifact workspace origin is unavailable or ambiguous')
  }
}
