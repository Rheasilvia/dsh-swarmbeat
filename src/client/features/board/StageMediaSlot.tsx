import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { StageArtifactView } from '@shared'
import { SlotErrorBoundary } from '@client/components/SlotErrorBoundary'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { StageDocumentViewer, type StageDocumentRenderers } from './StageDocumentViewer.tsx'
import { StageHtmlSandboxFrame } from './StageHtmlSandboxFrame.tsx'
import { StageImageViewport } from './StageImageViewport.tsx'
import { StageMermaidViewer } from './StageMermaidViewer.tsx'
import { resolveStageProbeFetch, StageStatusNotice } from './StageNotice.tsx'
import css from './SwarmStagePane.module.css'
import { buildStageContentUrl } from './stage-content-url.ts'

export interface StageMediaSlotProps {
  readonly swarmId: string
  readonly active: StageArtifactView
  readonly artifacts: readonly StageArtifactView[]
  readonly playingArtifactId: string | null
  readonly safeLoopbackUrl: string | null
  readonly compact?: boolean | undefined
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch
  readonly documentRenderers?: StageDocumentRenderers | undefined
  readonly refreshNonce?: number | undefined
  readonly setStageMediaPlaying: (artifactId: string, playing: boolean) => void
}

function StageLoopbackFrame({
  artifact,
  safeLoopbackUrl,
  t,
  fetchImpl,
  refreshNonce = 0,
}: {
  readonly artifact: StageArtifactView
  readonly safeLoopbackUrl: string
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl: typeof fetch | undefined
  readonly refreshNonce?: number | undefined
}) {
  const [retryNonce, setRetryNonce] = useState(0)
  const key = `${artifact.id}:${String(artifact.revision)}:${safeLoopbackUrl}:${String(retryNonce + refreshNonce)}`
  const [offlineKey, setOfflineKey] = useState<string | null>(null)

  useEffect(() => {
    const probe = resolveStageProbeFetch(fetchImpl)
    if (probe === undefined) return
    const controller = new AbortController()
    void probe(safeLoopbackUrl, {
      mode: 'no-cors',
      cache: 'no-store',
      signal: controller.signal,
    }).catch(() => {
      if (!controller.signal.aborted) {
        setOfflineKey(key)
      }
    })
    return () => controller.abort()
  }, [fetchImpl, key, safeLoopbackUrl])

  if (offlineKey === key) {
    return (
      <StageStatusNotice
        kind="localhostOffline"
        target={safeLoopbackUrl}
        t={t}
        onRetry={() => setRetryNonce((n) => n + 1)}
      />
    )
  }

  return (
    <iframe
      key={key}
      title={artifact.title}
      src={safeLoopbackUrl}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      data-testid="swarm-stage-iframe"
      className={css['frame']}
    />
  )
}

function renderNonMediaPreview(
  swarmId: string,
  artifact: StageArtifactView,
  safeLoopbackUrl: string | null,
  t: Translate<SwarmLocaleKey>,
  fetchImpl: typeof fetch | undefined,
  compact: boolean,
  refreshNonce: number,
  documentRenderers?: StageDocumentRenderers,
) {
  if (artifact.workspaceReleased) {
    return <StageStatusNotice kind="released" target={artifact.target} t={t} />
  }
  if (artifact.fileMissing === true) {
    return <StageStatusNotice kind="missing" target={artifact.target} t={t} />
  }
  if (artifact.kind === 'localhost') {
    if (safeLoopbackUrl === null) {
      return <StageStatusNotice kind="blocked" target={artifact.target} t={t} />
    }
    return (
      <StageLoopbackFrame
        artifact={artifact}
        safeLoopbackUrl={safeLoopbackUrl}
        t={t}
        fetchImpl={fetchImpl}
        refreshNonce={refreshNonce}
      />
    )
  }
  if (artifact.kind === 'image' || artifact.kind === 'svg') {
    const contentUrl = buildStageContentUrl({
      swarmId,
      artifactId: artifact.id,
      revision: artifact.revision,
    })
    return (
      <StageImageViewport
        key={artifact.id}
        artifact={artifact}
        contentUrl={contentUrl}
        compact={compact}
        t={t}
        fetchImpl={fetchImpl}
        refreshNonce={refreshNonce}
      />
    )
  }
  if (artifact.kind === 'pdf' || artifact.kind === 'markdown' || artifact.kind === 'data') {
    return (
      <StageDocumentViewer
        swarmId={swarmId}
        artifact={artifact}
        t={t}
        fetchImpl={fetchImpl}
        documentRenderers={documentRenderers}
        refreshNonce={refreshNonce}
      />
    )
  }
  if (artifact.kind === 'mermaid') {
    return (
      <StageMermaidViewer
        swarmId={swarmId}
        artifact={artifact}
        t={t}
        fetchImpl={fetchImpl}
        refreshNonce={refreshNonce}
      />
    )
  }
  if (artifact.kind === 'html' || artifact.kind === 'model3d') {
    return (
      <StageHtmlSandboxFrame
        swarmId={swarmId}
        artifact={artifact}
        t={t}
        fetchImpl={fetchImpl}
        refreshNonce={refreshNonce}
      />
    )
  }
  return null
}

function collectMountedMediaArtifacts(
  artifacts: readonly StageArtifactView[],
  active: StageArtifactView,
  playingArtifactId: string | null,
): readonly StageArtifactView[] {
  const playing =
    playingArtifactId !== null
      ? artifacts.find(
          (item) =>
            item.id === playingArtifactId &&
            !item.workspaceReleased &&
            item.fileMissing !== true &&
            (item.kind === 'audio' || item.kind === 'video'),
        )
      : undefined
  const list: StageArtifactView[] = []
  if (playing !== undefined) {
    list.push(playing)
  }
  if (
    !active.workspaceReleased &&
    active.fileMissing !== true &&
    (active.kind === 'audio' || active.kind === 'video') &&
    active.id !== playing?.id
  ) {
    list.push(active)
  }
  return list
}

export function StageMediaSlot({
  swarmId,
  active,
  artifacts,
  playingArtifactId,
  safeLoopbackUrl,
  compact = false,
  t,
  fetchImpl,
  documentRenderers,
  refreshNonce = 0,
  setStageMediaPlaying,
}: StageMediaSlotProps) {
  const [mediaRetryById, setMediaRetryById] = useState<Readonly<Record<string, number>>>({})
  const [mediaErrorKey, setMediaErrorKey] = useState<string | null>(null)
  const activeRetry = mediaRetryById[active.id] ?? 0
  const activeMediaKey = `${active.id}:${String(active.revision)}:${String(activeRetry)}`
  const activeMediaErrored =
    (active.kind === 'audio' || active.kind === 'video') && mediaErrorKey === activeMediaKey
  const playingRef = useRef(playingArtifactId)
  const setMediaPlayingRef = useRef(setStageMediaPlaying)
  useLayoutEffect(() => {
    playingRef.current = playingArtifactId
    setMediaPlayingRef.current = setStageMediaPlaying
  }, [playingArtifactId, setStageMediaPlaying])
  useEffect(
    () => () => {
      const currentPlayingId = playingRef.current
      if (currentPlayingId !== null) {
        setMediaPlayingRef.current(currentPlayingId, false)
      }
    },
    [],
  )
  const mountedMedia = collectMountedMediaArtifacts(artifacts, active, playingArtifactId)

  return (
    <SlotErrorBoundary
      fallbackText={t('slot.errorFallback')}
      retryLabel={t('slot.retry')}
      resetKeys={[swarmId, active.id, active.revision, refreshNonce]}
    >
      {activeMediaErrored ? (
        <StageStatusNotice
          kind="error"
          target={active.target}
          t={t}
          onRetry={() => {
            setMediaErrorKey(null)
            setMediaRetryById((prev) => ({
              ...prev,
              [active.id]: (prev[active.id] ?? 0) + 1,
            }))
          }}
        />
      ) : (
        renderNonMediaPreview(
          swarmId,
          active,
          safeLoopbackUrl,
          t,
          fetchImpl,
          compact,
          refreshNonce,
          documentRenderers,
        )
      )}
      {mountedMedia.map((media) => {
        const isActive = media.id === active.id
        const itemRetry = mediaRetryById[media.id] ?? 0
        const itemKey = `${media.id}:${String(media.revision)}:${String(itemRetry)}`
        if (isActive && activeMediaErrored) return null
        const baseMediaUrl = buildStageContentUrl({
          swarmId,
          artifactId: media.id,
          revision: media.revision,
        })
        const mediaUrl = itemRetry > 0 ? `${baseMediaUrl}&r=${String(itemRetry)}` : baseMediaUrl
        const sharedProps = {
          controls: true,
          preload: 'metadata' as const,
          src: mediaUrl,
          'aria-label': media.title,
          hidden: !isActive,
          'data-artifact-id': media.id,
          ...(isActive ? {} : { 'data-background': 'true' }),
          onPlay: () => setStageMediaPlaying(media.id, true),
          onPause: () => setStageMediaPlaying(media.id, false),
          onEnded: () => setStageMediaPlaying(media.id, false),
          onError: () => {
            setMediaErrorKey(itemKey)
            setStageMediaPlaying(media.id, false)
          },
        }
        const mediaEl =
          media.kind === 'audio' ? (
            <audio
              data-testid="swarm-stage-audio"
              className={isActive ? css['audio'] : css['hiddenMedia']}
              {...sharedProps}
            >
              <track kind="captions" />
            </audio>
          ) : (
            <video
              data-testid="swarm-stage-video"
              className={isActive ? css['video'] : css['hiddenMedia']}
              {...sharedProps}
            >
              <track kind="captions" />
            </video>
          )
        return isActive ? (
          <div key={media.id} className={cx(primitives['col'], css['mediaWrap'])}>
            {mediaEl}
          </div>
        ) : (
          <div key={media.id} hidden className={css['hiddenMedia']}>
            {mediaEl}
          </div>
        )
      })}
    </SlotErrorBoundary>
  )
}
