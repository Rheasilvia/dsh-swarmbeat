import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useState } from 'react'
import type { StageArtifactView } from '@shared'
import { SlotErrorBoundary } from '@client/components/SlotErrorBoundary'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { StageHtmlSandboxFrame } from './StageHtmlSandboxFrame.tsx'
import { StageImageViewport } from './StageImageViewport.tsx'
import { StageNotice } from './StageNotice.tsx'
import css from './SwarmStagePane.module.css'
import { buildStageContentUrl } from './stage-content-url.ts'

export interface StageMediaSlotProps {
  readonly swarmId: string
  readonly active: StageArtifactView
  readonly artifacts: readonly StageArtifactView[]
  readonly playingArtifactId: string | null
  readonly safeLoopbackUrl: string | null
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch
  readonly setStageMediaPlaying: (artifactId: string, playing: boolean) => void
}

function renderNonMediaPreview(
  swarmId: string,
  artifact: StageArtifactView,
  safeLoopbackUrl: string | null,
  t: Translate<SwarmLocaleKey>,
  fetchImpl: typeof fetch | undefined,
) {
  if (artifact.workspaceReleased) {
    return (
      <StageNotice
        testId="swarm-stage-released"
        title={t('stage.released')}
        target={artifact.target}
      />
    )
  }
  if (artifact.kind === 'localhost') {
    if (safeLoopbackUrl === null) {
      return (
        <StageNotice
          testId="swarm-stage-blocked"
          title={t('stage.blockedUrl')}
          target={artifact.target}
          isAlert
        />
      )
    }
    return (
      <iframe
        key={`${artifact.id}:${String(artifact.revision)}`}
        title={artifact.title}
        src={safeLoopbackUrl}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        data-testid="swarm-stage-iframe"
        className={css['frame']}
      />
    )
  }
  if (artifact.kind === 'image' || artifact.kind === 'svg') {
    const contentUrl = buildStageContentUrl({
      swarmId,
      artifactId: artifact.id,
      revision: artifact.revision,
    })
    return <StageImageViewport artifact={artifact} contentUrl={contentUrl} t={t} />
  }
  if (artifact.kind === 'html' || artifact.kind === 'model3d') {
    return (
      <StageHtmlSandboxFrame
        swarmId={swarmId}
        artifact={artifact}
        t={t}
        {...(fetchImpl !== undefined ? { fetchImpl } : {})}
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
            (item.kind === 'audio' || item.kind === 'video'),
        )
      : undefined
  const list: StageArtifactView[] = []
  if (playing !== undefined) {
    list.push(playing)
  }
  if (
    !active.workspaceReleased &&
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
  t,
  fetchImpl,
  setStageMediaPlaying,
}: StageMediaSlotProps) {
  const [mediaErrorKey, setMediaErrorKey] = useState<string | null>(null)
  const activeMediaKey = `${active.id}:${String(active.revision)}`
  const activeMediaErrored =
    (active.kind === 'audio' || active.kind === 'video') && mediaErrorKey === activeMediaKey
  const mountedMedia = collectMountedMediaArtifacts(artifacts, active, playingArtifactId)

  return (
    <SlotErrorBoundary
      fallbackText={t('slot.errorFallback')}
      retryLabel={t('slot.retry')}
      resetKeys={[swarmId, active.id, active.revision]}
    >
      {activeMediaErrored ? (
        <StageNotice
          testId="swarm-stage-error"
          title={t('stage.loadError')}
          target={active.target}
          isAlert
        />
      ) : (
        renderNonMediaPreview(swarmId, active, safeLoopbackUrl, t, fetchImpl)
      )}
      {mountedMedia.map((media) => {
        const isActive = media.id === active.id
        const itemKey = `${media.id}:${String(media.revision)}`
        if (isActive && activeMediaErrored) return null
        const mediaUrl = buildStageContentUrl({
          swarmId,
          artifactId: media.id,
          revision: media.revision,
        })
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
