import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useState } from 'react'
import type { StageArtifactView } from '@shared'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { StageKindIcon } from './StageKindIcon.tsx'
import { resolveStageHttpErrorStatus } from './StageNotice.tsx'
import css from './StageThumbImage.module.css'
import { buildStageContentUrl } from './stage-content-url.ts'

export type StageThumbSize = 'card' | 'mini' | 'strip'

export interface StageThumbImageProps {
  readonly artifact?: StageArtifactView | undefined
  readonly swarmId: string
  readonly fallbackKind?: StageArtifactView['kind'] | undefined
  readonly target: string
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch | undefined
  readonly size?: StageThumbSize | undefined
  readonly className?: string | undefined
}

interface FetchThumbState {
  readonly url: string
  readonly status: 'loaded' | 'error'
  readonly objectUrl: string | null
  readonly errorKind: 'missing' | 'released' | 'error' | null
}

function isImageArtifact(artifact: StageArtifactView | undefined): artifact is StageArtifactView {
  return artifact !== undefined && (artifact.kind === 'image' || artifact.kind === 'svg')
}

function fallbackToneClass(kind: StageArtifactView['kind'], muted: boolean): string | undefined {
  if (muted) return css['tMuted']
  if (kind === 'model3d') return css['t3d']
  if (kind === 'video' || kind === 'audio') return css['tMedia']
  if (kind === 'html' || kind === 'localhost') return css['tWeb']
  return undefined
}

export function StageThumbImage({
  artifact,
  swarmId,
  fallbackKind,
  target,
  t,
  fetchImpl,
  size = 'card',
  className,
}: StageThumbImageProps) {
  const [frameEl, setFrameEl] = useState<HTMLDivElement | null>(null)
  const [visibleForUrl, setVisibleForUrl] = useState<string | null>(null)
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null)
  const [fetched, setFetched] = useState<FetchThumbState | null>(null)

  const kind: StageArtifactView['kind'] = artifact?.kind ?? fallbackKind ?? 'image'
  const isMissing = artifact?.fileMissing === true
  const isReleased = artifact?.workspaceReleased === true
  const canLoadImage = !isMissing && !isReleased && isImageArtifact(artifact)
  const contentUrl =
    canLoadImage && artifact !== undefined
      ? buildStageContentUrl({ swarmId, artifactId: artifact.id, revision: artifact.revision })
      : null

  const needsBlobFetch = fetchImpl !== undefined && contentUrl !== null
  const isObserverVisible =
    !needsBlobFetch || typeof IntersectionObserver === 'undefined' || visibleForUrl === contentUrl

  useEffect(() => {
    if (!needsBlobFetch || frameEl === null || contentUrl === null) return undefined
    if (typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisibleForUrl(contentUrl)
        observer.disconnect()
      }
    })
    observer.observe(frameEl)
    return () => observer.disconnect()
  }, [contentUrl, frameEl, needsBlobFetch])

  useEffect(() => {
    if (!needsBlobFetch || !isObserverVisible || contentUrl === null || fetchImpl === undefined) {
      return undefined
    }
    const controller = new AbortController()
    let createdUrl: string | null = null
    void fetchImpl(contentUrl, { method: 'GET', cache: 'no-store', signal: controller.signal })
      .then(async (resp) => {
        if (controller.signal.aborted) return
        if (!resp.ok) {
          setFetched({
            url: contentUrl,
            status: 'error',
            objectUrl: null,
            errorKind: resolveStageHttpErrorStatus(resp.status),
          })
          return
        }
        if (typeof URL.createObjectURL !== 'function') {
          setFetched({ url: contentUrl, status: 'error', objectUrl: null, errorKind: 'error' })
          return
        }
        const blob = await resp.blob()
        if (controller.signal.aborted) return
        const nextUrl = URL.createObjectURL(blob)
        createdUrl = nextUrl
        setFetched({ url: contentUrl, status: 'loaded', objectUrl: nextUrl, errorKind: null })
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setFetched({ url: contentUrl, status: 'error', objectUrl: null, errorKind: 'error' })
      })
    return () => {
      controller.abort()
      if (createdUrl !== null && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(createdUrl)
      }
    }
  }, [contentUrl, fetchImpl, isObserverVisible, needsBlobFetch])

  const activeFetched = fetched !== null && fetched.url === contentUrl ? fetched : null
  const resolvedSrc =
    contentUrl === null
      ? null
      : fetchImpl === undefined
        ? brokenUrl === contentUrl
          ? null
          : contentUrl
        : activeFetched?.status === 'loaded' && brokenUrl !== activeFetched.objectUrl
          ? activeFetched.objectUrl
          : null

  const frameClass = cx(
    primitives['shrink0'],
    css['frame'],
    size === 'mini' ? css['mini'] : size === 'strip' ? css['strip'] : undefined,
    className,
  )
  const iconClass = size === 'mini' ? undefined : size === 'strip' ? css['iStrip'] : css['iCard']
  const showLabel = size !== 'mini'

  const effectiveMissing = isMissing || activeFetched?.errorKind === 'missing'
  const effectiveReleased = isReleased || activeFetched?.errorKind === 'released'
  const mutedFallback = effectiveMissing || effectiveReleased || activeFetched?.status === 'error'
  const labelText = effectiveMissing
    ? t('overview.reelThumbMissing')
    : effectiveReleased
      ? t('overview.reelThumbReleased')
      : kind

  return (
    <div
      ref={setFrameEl}
      className={frameClass}
      data-testid="swarm-stage-thumb"
      data-state={
        resolvedSrc !== null
          ? 'image'
          : effectiveMissing
            ? 'missing'
            : effectiveReleased
              ? 'released'
              : 'fallback'
      }
    >
      {resolvedSrc !== null ? (
        <img
          src={resolvedSrc}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          className={css['img']}
          onError={() => setBrokenUrl(resolvedSrc)}
        />
      ) : (
        <div
          className={cx(
            css['fallback'],
            primitives['minW0'],
            fallbackToneClass(kind, mutedFallback),
          )}
        >
          <StageKindIcon kind={kind} target={target} className={iconClass} />
          {showLabel ? (
            <span className={cx(primitives['ellipsis'], primitives['tabular'], css['label'])}>
              {labelText}
            </span>
          ) : null}
        </div>
      )}
    </div>
  )
}
