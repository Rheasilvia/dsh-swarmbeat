import type { StageArtifactView } from '@shared'
import type { BoardTabRequest } from '@client/state/board-sync'
import type {
  StageHostMode,
  StageSwarmRuntime,
  UiPreferencesStore,
} from '@client/state/preferences'

export function activateStageHost(
  prefsStore: UiPreferencesStore,
  swarmId: string,
  host: StageHostMode,
  patch?: Partial<StageSwarmRuntime>,
): void {
  const tab = prefsStore.getSnapshot().swarms[swarmId]?.activeTab
  const prior =
    host === 'board-tab' && tab !== undefined && tab !== 'stage'
      ? { priorBoardTab: tab }
      : undefined
  prefsStore.setSwarmStageHost(swarmId, host)
  prefsStore.updateStageRuntime(swarmId, (cur) => ({
    ...cur,
    ...prior,
    open: true,
    minimized: false,
    userClosed: false,
    ...patch,
  }))
}

export interface StageSelectionState {
  readonly swarmId: string
  readonly followLive: boolean
  readonly selectedArtifactId: string | null
  readonly playingArtifactId: string | null
  readonly unreadArtifactIds: ReadonlySet<string>
  readonly knownSignatures: ReadonlyMap<string, string>
  readonly lastTabRequestNonce: number | null
}

interface SelectionCore {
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

function buildCore(
  followLive: boolean,
  selectedArtifactId: string | null,
  playingArtifactId: string | null,
  unreadArtifactIds: ReadonlySet<string>,
  artifacts: readonly StageArtifactView[],
  lastTabRequestNonce: number | null,
): SelectionCore {
  return {
    followLive,
    selectedArtifactId,
    playingArtifactId,
    unreadArtifactIds,
    knownSignatures: new Map(artifacts.map((a) => [a.id, signatureOf(a)])),
    lastTabRequestNonce,
  }
}

function resolveFocusArtifactId(
  artifacts: readonly StageArtifactView[],
  tabRequest: BoardTabRequest | undefined,
  prevNonce: number | null,
): string | null {
  if (
    tabRequest?.tab !== 'stage' ||
    tabRequest.artifactId === undefined ||
    tabRequest.nonce === prevNonce
  ) {
    return null
  }
  return artifacts.some((a) => a.id === tabRequest.artifactId) ? tabRequest.artifactId : null
}

function reconcileSelectionCore(
  state: SelectionCore,
  artifacts: readonly StageArtifactView[],
  tabRequest?: BoardTabRequest,
): SelectionCore {
  const nextNonce = tabRequest?.nonce ?? null
  const focusId = resolveFocusArtifactId(artifacts, tabRequest, state.lastTabRequestNonce)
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

  let nextFollow = state.followLive
  let nextSelected: string | null
  let unread: Set<string>
  if (focusId !== null) {
    nextFollow = false
    nextSelected = focusId
    unread = new Set(state.unreadArtifactIds)
    unread.delete(focusId)
  } else if (state.followLive) {
    nextSelected =
      (changed.length > 0 ? pickLatestStageArtifactId(changed) : null) ??
      (selectedExists ? state.selectedArtifactId : pickLatestStageArtifactId(artifacts))
    unread = new Set()
  } else {
    nextSelected = selectedExists ? state.selectedArtifactId : pickLatestStageArtifactId(artifacts)
    unread = new Set(
      [...state.unreadArtifactIds].filter(
        (id) => id !== nextSelected && artifacts.some((a) => a.id === id),
      ),
    )
    for (const item of changed) {
      if (item.id !== nextSelected) unread.add(item.id)
    }
  }
  return buildCore(nextFollow, nextSelected, nextPlayingId, unread, artifacts, nextNonce)
}

export function applySelectArtifactToRuntime(
  runtime: StageSwarmRuntime,
  artifactId: string,
): StageSwarmRuntime {
  const unread = new Set(runtime.unreadArtifactIds)
  unread.delete(artifactId)
  return {
    ...runtime,
    initialized: true,
    followLive: false,
    selectedArtifactId: artifactId,
    unreadArtifactIds: unread,
  }
}

export function applyToggleLiveToRuntime(
  runtime: StageSwarmRuntime,
  artifacts: readonly StageArtifactView[],
): StageSwarmRuntime {
  return runtime.followLive
    ? { ...runtime, initialized: true, followLive: false }
    : {
        ...runtime,
        initialized: true,
        followLive: true,
        selectedArtifactId: pickLatestStageArtifactId(artifacts),
        unreadArtifactIds: new Set(),
      }
}

export function applyMediaPlayingToRuntime(
  runtime: StageSwarmRuntime,
  artifactId: string,
  playing: boolean,
): StageSwarmRuntime {
  if (playing) {
    if (!runtime.followLive && runtime.playingArtifactId === artifactId && runtime.initialized) {
      return runtime
    }
    return { ...runtime, initialized: true, followLive: false, playingArtifactId: artifactId }
  }
  if (runtime.playingArtifactId !== artifactId && runtime.initialized) return runtime
  return { ...runtime, initialized: true, playingArtifactId: null }
}

export function reconcileStageRuntime(
  runtime: StageSwarmRuntime,
  artifacts: readonly StageArtifactView[],
  prefsLiveFollow: boolean,
  tabRequest?: BoardTabRequest,
): StageSwarmRuntime {
  if (
    !runtime.initialized &&
    artifacts.length === 0 &&
    tabRequest === undefined &&
    runtime.followLive === prefsLiveFollow
  ) {
    return runtime
  }
  const seed = runtime.initialized
    ? runtime
    : { ...runtime, initialized: true, followLive: prefsLiveFollow }
  const nextCore = reconcileSelectionCore(seed, artifacts, tabRequest)
  if (!runtime.initialized) {
    const focusId = resolveFocusArtifactId(artifacts, tabRequest, seed.lastTabRequestNonce)
    const canPreserve =
      focusId === null &&
      seed.selectedArtifactId !== null &&
      artifacts.some((a) => a.id === seed.selectedArtifactId)
    const preservedId = canPreserve ? seed.selectedArtifactId : nextCore.selectedArtifactId
    const latestId = pickLatestStageArtifactId(artifacts)
    const preservedNonLatest = canPreserve && latestId !== null && preservedId !== latestId
    return {
      ...seed,
      ...nextCore,
      selectedArtifactId: preservedId,
      followLive: preservedNonLatest ? false : nextCore.followLive,
      unreadArtifactIds: new Set(),
    }
  }
  return nextCore === runtime ? runtime : { ...runtime, ...nextCore }
}

export function clearStagePlayingArtifact(prefsStore: UiPreferencesStore, swarmId: string): void {
  prefsStore.updateStageRuntime(swarmId, (cur) =>
    cur.playingArtifactId === null ? cur : { ...cur, playingArtifactId: null },
  )
}

export function runtimeToStageSelection(
  swarmId: string,
  runtime: StageSwarmRuntime,
): StageSelectionState {
  return { swarmId, ...runtime }
}
