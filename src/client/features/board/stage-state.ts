import type { StageArtifactView } from '@shared'
import type { BoardTabRequest } from '@client/state/board-sync'

export interface StageSelectionState {
  readonly swarmId: string
  readonly followLive: boolean
  readonly selectedArtifactId: string | null
  readonly playingArtifactId: string | null
  readonly unreadArtifactIds: ReadonlySet<string>
  readonly knownSignatures: ReadonlyMap<string, string>
  readonly lastTabRequestNonce: number | null
}

function signatureOf(a: StageArtifactView): string {
  return `${String(a.revision)}:${a.updatedAt}:${a.workspaceReleased ? '1' : '0'}:${a.title}:${a.target}`
}

function resolvePlayingArtifactId(
  playingArtifactId: string | null,
  artifacts: readonly StageArtifactView[],
): string | null {
  if (playingArtifactId === null) return null
  const found = artifacts.find(
    (item) =>
      item.id === playingArtifactId &&
      !item.workspaceReleased &&
      (item.kind === 'audio' || item.kind === 'video'),
  )
  return found !== undefined ? found.id : null
}

export function pickLatestStageArtifactId(artifacts: readonly StageArtifactView[]): string | null {
  let best: StageArtifactView | null = null
  for (const item of artifacts) {
    if (best === null || item.updatedAt >= best.updatedAt) best = item
  }
  return best?.id ?? null
}

function buildState(
  swarmId: string,
  followLive: boolean,
  selectedArtifactId: string | null,
  playingArtifactId: string | null,
  unreadArtifactIds: ReadonlySet<string>,
  artifacts: readonly StageArtifactView[],
  lastTabRequestNonce: number | null,
): StageSelectionState {
  return {
    swarmId,
    followLive,
    selectedArtifactId,
    playingArtifactId,
    unreadArtifactIds,
    knownSignatures: new Map(artifacts.map((a) => [a.id, signatureOf(a)])),
    lastTabRequestNonce,
  }
}

export function createInitialStageSelectionState(
  swarmId: string,
  artifacts: readonly StageArtifactView[],
  tabRequest?: BoardTabRequest,
): StageSelectionState {
  const focusId =
    tabRequest?.tab === 'stage' &&
    tabRequest.artifactId !== undefined &&
    artifacts.some((a) => a.id === tabRequest.artifactId)
      ? tabRequest.artifactId
      : null
  return buildState(
    swarmId,
    focusId === null,
    focusId ?? pickLatestStageArtifactId(artifacts),
    null,
    new Set(),
    artifacts,
    tabRequest?.nonce ?? null,
  )
}

export function reconcileStageSelection(
  state: StageSelectionState,
  swarmId: string,
  artifacts: readonly StageArtifactView[],
  tabRequest?: BoardTabRequest,
): StageSelectionState {
  if (state.swarmId !== swarmId) {
    return createInitialStageSelectionState(swarmId, artifacts, tabRequest)
  }

  const nextNonce = tabRequest?.nonce ?? null
  const focusId =
    tabRequest?.tab === 'stage' &&
    tabRequest.artifactId !== undefined &&
    nextNonce !== state.lastTabRequestNonce &&
    artifacts.some((a) => a.id === tabRequest.artifactId)
      ? tabRequest.artifactId
      : null

  const changed = artifacts.filter((a) => state.knownSignatures.get(a.id) !== signatureOf(a))
  const selectedExists =
    state.selectedArtifactId !== null && artifacts.some((a) => a.id === state.selectedArtifactId)
  const nextPlayingId = resolvePlayingArtifactId(state.playingArtifactId, artifacts)

  if (
    focusId === null &&
    changed.length === 0 &&
    artifacts.length === state.knownSignatures.size &&
    nextPlayingId === state.playingArtifactId &&
    (selectedExists || artifacts.length === 0)
  ) {
    return state
  }

  if (focusId !== null) {
    const unread = new Set(state.unreadArtifactIds)
    unread.delete(focusId)
    return buildState(swarmId, false, focusId, nextPlayingId, unread, artifacts, nextNonce)
  }

  if (state.followLive) {
    const nextSelected =
      (changed.length > 0 ? pickLatestStageArtifactId(changed) : null) ??
      (selectedExists ? state.selectedArtifactId : pickLatestStageArtifactId(artifacts))
    return buildState(swarmId, true, nextSelected, nextPlayingId, new Set(), artifacts, nextNonce)
  }

  const nextSelected = selectedExists
    ? state.selectedArtifactId
    : pickLatestStageArtifactId(artifacts)
  const unread = new Set<string>()
  for (const existing of state.unreadArtifactIds) {
    if (existing !== nextSelected && artifacts.some((a) => a.id === existing)) {
      unread.add(existing)
    }
  }
  for (const item of changed) {
    if (item.id !== nextSelected) unread.add(item.id)
  }
  return buildState(swarmId, false, nextSelected, nextPlayingId, unread, artifacts, nextNonce)
}

export function applySelectStageArtifact(
  state: StageSelectionState,
  artifactId: string,
): StageSelectionState {
  const unread = new Set(state.unreadArtifactIds)
  unread.delete(artifactId)
  return { ...state, followLive: false, selectedArtifactId: artifactId, unreadArtifactIds: unread }
}

export function applyToggleStageLive(
  state: StageSelectionState,
  artifacts: readonly StageArtifactView[],
): StageSelectionState {
  return state.followLive
    ? { ...state, followLive: false }
    : {
        ...state,
        followLive: true,
        selectedArtifactId: pickLatestStageArtifactId(artifacts),
        unreadArtifactIds: new Set(),
      }
}

export function applySetStageMediaPlaying(
  state: StageSelectionState,
  artifactId: string,
  playing: boolean,
): StageSelectionState {
  if (playing) {
    if (!state.followLive && state.playingArtifactId === artifactId) return state
    return { ...state, followLive: false, playingArtifactId: artifactId }
  }
  if (state.playingArtifactId !== artifactId) return state
  return { ...state, playingArtifactId: null }
}
