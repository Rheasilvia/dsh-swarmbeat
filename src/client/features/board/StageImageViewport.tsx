import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { StageArtifactView } from '@shared'
import { CanvasZoomControls } from '@client/components/CanvasZoomControls'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import { IDENTITY_VIEWPORT, type CanvasViewport } from '@client/domain/canvas-viewport'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { useCanvasViewport } from '@client/hooks/useCanvasViewport'
import css from './StageImageViewport.module.css'
import {
  resolveStageHttpErrorStatus,
  resolveStageProbeFetch,
  StageStatusNotice,
} from './StageNotice.tsx'

export interface StageImageViewportProps {
  readonly artifact: StageArtifactView
  readonly contentUrl: string
  readonly compact?: boolean | undefined
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch | undefined
  readonly refreshNonce?: number | undefined
}

type ImageErrorKind = 'missing' | 'released' | 'error'

interface ImageLoadMeta {
  readonly id: string
  readonly revKey: string
  readonly width: number
  readonly height: number
  readonly loaded: boolean
  readonly error: ImageErrorKind | null
}

export function StageImageViewport({
  artifact,
  contentUrl,
  compact = false,
  t,
  fetchImpl,
  refreshNonce = 0,
}: StageImageViewportProps) {
  const [retryNonce, setRetryNonce] = useState(0)
  const effectiveNonce = retryNonce + refreshNonce
  const revKey = `${artifact.id}:${String(artifact.revision)}:${String(effectiveNonce)}`
  const imgSrc = effectiveNonce > 0 ? `${contentUrl}&r=${String(effectiveNonce)}` : contentUrl
  const surfaceRef = useRef<HTMLElement | null>(null)
  const [surfaceEl, setSurfaceEl] = useState<HTMLElement | null>(null)
  const [viewport, setViewport] = useState<CanvasViewport>(IDENTITY_VIEWPORT)
  const [containerDims, setContainerDims] = useState<{
    readonly width: number
    readonly height: number
  }>({
    width: 0,
    height: 0,
  })
  const [meta, setMeta] = useState<ImageLoadMeta>({
    id: artifact.id,
    revKey,
    width: 800,
    height: 600,
    loaded: false,
    error: null,
  })

  if (meta.id !== artifact.id) {
    setViewport(IDENTITY_VIEWPORT)
    setMeta({ id: artifact.id, revKey, width: 800, height: 600, loaded: false, error: null })
  } else if (meta.revKey !== revKey) {
    setMeta({ ...meta, revKey, loaded: false, error: null })
  }

  useEffect(() => {
    const el = surfaceEl
    if (el === null) return undefined
    const syncDims = (): void => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        setContainerDims((prev) =>
          prev.width === rect.width && prev.height === rect.height
            ? prev
            : { width: rect.width, height: rect.height },
        )
      }
    }
    syncDims()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(syncDims)
    observer.observe(el)
    return () => observer.disconnect()
  }, [surfaceEl])

  useEffect(() => {
    if (meta.error !== 'error') return
    const probe = resolveStageProbeFetch(fetchImpl)
    if (probe === undefined) return
    const controller = new AbortController()
    void probe(imgSrc, { method: 'HEAD', cache: 'no-store', signal: controller.signal })
      .then((resp) => {
        if (controller.signal.aborted) return
        const nextError: ImageErrorKind = resolveStageHttpErrorStatus(resp.status)
        if (nextError !== 'error') {
          setMeta((prev) =>
            prev.revKey === revKey && prev.error === 'error' ? { ...prev, error: nextError } : prev,
          )
        }
      })
      .catch(() => undefined)
    return () => controller.abort()
  }, [fetchImpl, imgSrc, meta.error, revKey])

  const baseViewBox = useMemo(
    () => ({ x: 0, y: 0, width: meta.width, height: meta.height }),
    [meta.height, meta.width],
  )
  const { isPanning, zoomControls, svgHandlers, canvasRef } = useCanvasViewport<HTMLElement>({
    svgRef: surfaceRef,
    baseViewBox,
    viewport,
    onViewportChange: setViewport,
    resetKey: artifact.id,
    disabled: meta.error !== null,
  })
  const attachSurfaceRef = useCallback(
    (node: HTMLElement | null): void => {
      surfaceRef.current = node
      setSurfaceEl((prev) => (prev === node ? prev : node))
      canvasRef(node)
    },
    [canvasRef],
  )

  if (meta.error !== null) {
    return (
      <StageStatusNotice
        kind={meta.error}
        target={artifact.target}
        t={t}
        onRetry={meta.error === 'released' ? undefined : () => setRetryNonce((n) => n + 1)}
      />
    )
  }

  const baseScale =
    containerDims.width > 0 && containerDims.height > 0
      ? Math.min(containerDims.width / baseViewBox.width, containerDims.height / baseViewBox.height)
      : 1
  const tx = -viewport.panX * viewport.zoom * baseScale
  const ty = -viewport.panY * viewport.zoom * baseScale
  const isTransformed = viewport.zoom !== 1 || viewport.panX !== 0 || viewport.panY !== 0

  return (
    <div
      data-testid="swarm-stage-image-viewport"
      data-compact={compact ? 'true' : undefined}
      className={cx(primitives['col'], primitives['grow'], primitives['minW0'], css['wrap'])}
    >
      <section
        ref={attachSurfaceRef}
        aria-label={t('stage.imageCanvasLabel')}
        data-testid="swarm-stage-image-surface"
        data-panning={isPanning ? 'true' : undefined}
        className={css['surface']}
        {...svgHandlers}
      >
        <img
          src={imgSrc}
          alt={artifact.title}
          draggable={false}
          data-testid="swarm-stage-image"
          className={css['image']}
          style={
            isTransformed
              ? {
                  transform: `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px) scale(${String(viewport.zoom)})`,
                }
              : undefined
          }
          onLoad={(event) => {
            const img = event.currentTarget
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              setMeta({
                id: artifact.id,
                revKey,
                width: img.naturalWidth,
                height: img.naturalHeight,
                loaded: true,
                error: null,
              })
            }
          }}
          onError={() =>
            setMeta((prev) => ({
              ...prev,
              id: artifact.id,
              revKey,
              loaded: false,
              error: 'error',
            }))
          }
        />
      </section>
      {meta.loaded && meta.width > 0 && meta.height > 0 ? (
        <span
          data-testid="swarm-stage-image-dims"
          className={cx(primitives['tabular'], css['dimsBadge'])}
        >
          {`${String(meta.width)} × ${String(meta.height)}`}
        </span>
      ) : null}
      <CanvasZoomControls controls={zoomControls} t={t} />
    </div>
  )
}
