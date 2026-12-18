import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useRef, useState } from 'react'
import type { StageArtifactView } from '@shared'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { useClipboardCopy } from '@client/hooks/useClipboardCopy'
import frameCss from './StageHtmlSandboxFrame.module.css'
import css from './StageMermaidViewer.module.css'
import { StageStatusNotice } from './StageNotice.tsx'
import overviewCss from './SwarmOverviewPane.module.css'
import { buildMermaidViewerSrcDoc, buildStageContentUrl } from './stage-content-url.ts'

export interface StageMermaidViewerProps {
  readonly swarmId: string
  readonly artifact: StageArtifactView
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch | undefined
  readonly refreshNonce?: number | undefined
}

type MermaidLoadState =
  | { readonly status: 'loading'; readonly key: string }
  | { readonly status: 'released'; readonly key: string }
  | { readonly status: 'missing'; readonly key: string }
  | { readonly status: 'error'; readonly key: string }
  | {
      readonly status: 'ready'
      readonly key: string
      readonly srcDoc: string
      readonly source: string
    }

function hasMessageType(data: unknown, expected: string): boolean {
  return typeof data === 'object' && data !== null && 'type' in data && data.type === expected
}

function resolveSvgExportName(target: string): string {
  const clean = target.trim().replaceAll('\\', '/')
  const base = clean.slice(clean.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  return `${stem || 'diagram'}.svg`
}

export function StageMermaidViewer({
  swarmId,
  artifact,
  t,
  fetchImpl = globalThis.fetch,
  refreshNonce = 0,
}: StageMermaidViewerProps) {
  const [retryNonce, setRetryNonce] = useState(0)
  const effectiveNonce = retryNonce + refreshNonce
  const artifactKey = `${swarmId}:${artifact.id}:${String(artifact.revision)}:${String(effectiveNonce)}`
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const [state, setState] = useState<MermaidLoadState>({ status: 'loading', key: artifactKey })
  const [offlineKey, setOfflineKey] = useState<string | null>(null)
  const [sourceModeKey, setSourceModeKey] = useState<string | null>(null)
  const [renderedSvg, setRenderedSvg] = useState<{
    readonly key: string
    readonly svg: string
  } | null>(null)
  const [zoomState, setZoomState] = useState<{ readonly key: string; readonly value: number }>({
    key: artifactKey,
    value: 1,
  })
  const { status: copyStatus, copy } = useClipboardCopy()

  const baseContentUrl = buildStageContentUrl({
    swarmId,
    artifactId: artifact.id,
    revision: artifact.revision,
  })
  const contentUrl =
    effectiveNonce > 0 ? `${baseContentUrl}&r=${String(effectiveNonce)}` : baseContentUrl

  useEffect(() => {
    const controller = new AbortController()
    const run = async (): Promise<void> => {
      try {
        const resp = await fetchImpl(contentUrl, {
          method: 'GET',
          cache: 'no-store',
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        if (resp.status === 410) {
          setState({ status: 'released', key: artifactKey })
          return
        }
        if (resp.status === 404) {
          setState({ status: 'missing', key: artifactKey })
          return
        }
        if (!resp.ok) {
          setState({ status: 'error', key: artifactKey })
          return
        }
        const source = await resp.text()
        if (!controller.signal.aborted) {
          setState({
            status: 'ready',
            key: artifactKey,
            srcDoc: buildMermaidViewerSrcDoc(),
            source,
          })
        }
      } catch {
        if (!controller.signal.aborted) {
          setState({ status: 'error', key: artifactKey })
        }
      }
    }
    void run()
    return () => controller.abort()
  }, [artifactKey, contentUrl, fetchImpl])

  useEffect(() => {
    if (state.status !== 'ready' || state.key !== artifactKey) return undefined
    const handleMessage = (event: MessageEvent<unknown>): void => {
      const frameWindow = iframeRef.current?.contentWindow
      if (frameWindow == null || event.source !== frameWindow) return
      if (hasMessageType(event.data, 'swarm-stage-mermaid-offline')) {
        setOfflineKey(artifactKey)
        return
      }
      if (hasMessageType(event.data, 'swarm-stage-mermaid-ready')) {
        frameWindow.postMessage({ type: 'swarm-stage-mermaid-data', source: state.source }, '*')
        return
      }
      if (hasMessageType(event.data, 'swarm-stage-mermaid-rendered')) {
        const payload = event.data as { readonly svg?: unknown; readonly zoom?: unknown }
        if (typeof payload.svg === 'string') {
          setRenderedSvg({ key: artifactKey, svg: payload.svg })
        }
        if (typeof payload.zoom === 'number' && Number.isFinite(payload.zoom)) {
          setZoomState({ key: artifactKey, value: payload.zoom })
        }
        return
      }
      if (hasMessageType(event.data, 'swarm-stage-mermaid-zoom')) {
        const payload = event.data as { readonly zoom?: unknown }
        if (typeof payload.zoom === 'number' && Number.isFinite(payload.zoom)) {
          setZoomState({ key: artifactKey, value: payload.zoom })
        }
      }
    }
    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [artifactKey, state])

  if (state.key !== artifactKey || state.status === 'loading') {
    return (
      <output data-testid="swarm-stage-loading" aria-busy="true" className={primitives['emptyBox']}>
        {t('stage.loading')}
      </output>
    )
  }
  if (state.status === 'released' || state.status === 'missing' || state.status === 'error') {
    return (
      <StageStatusNotice
        kind={state.status}
        target={artifact.target}
        t={t}
        onRetry={state.status === 'released' ? undefined : () => setRetryNonce((n) => n + 1)}
      />
    )
  }
  if (offlineKey === artifactKey) {
    const clean = artifact.target.trim().replaceAll('\\', '/')
    const name = clean.slice(clean.lastIndexOf('/') + 1)
    return (
      <StageStatusNotice kind="offlineMermaid" target={artifact.target} t={t}>
        <pre data-testid="swarm-stage-mermaid-fallback" className={frameCss['mermaidFallback']}>
          <code>{state.source}</code>
        </pre>
        <a
          href={contentUrl}
          download={name}
          data-testid="swarm-stage-download"
          className={cx(
            primitives['pill'],
            primitives['focusRing'],
            overviewCss['subCardActionBtn'],
            frameCss['downloadLink'],
          )}
        >
          {t('stage.download')}
        </a>
      </StageStatusNotice>
    )
  }

  const isSource = sourceModeKey === artifactKey
  const zoom = zoomState.key === artifactKey ? zoomState.value : 1
  const currentSvg =
    renderedSvg !== null && renderedSvg.key === artifactKey ? renderedSvg.svg : null
  const pct = `${String(Math.round(zoom * 100))}%`
  const copyLabel =
    copyStatus === 'copied'
      ? t('stage.copied')
      : copyStatus === 'failed'
        ? t('stage.copyFailed')
        : t('stage.copy')

  const sendViewportAction = (action: 'in' | 'out' | 'reset'): void => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'swarm-stage-mermaid-viewport', action },
      '*',
    )
  }

  const exportSvg = (): void => {
    if (currentSvg === null || typeof URL.createObjectURL !== 'function') return
    const blob = new Blob([currentSvg], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = resolveSvgExportName(artifact.target)
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <div className={cx(primitives['col'], css['wrap'])}>
      <div data-testid="swarm-stage-mermaid-controls" className={css['toolbar']}>
        <div className={css['group']}>
          <button
            type="button"
            data-testid="swarm-stage-mermaid-mode-diagram"
            aria-pressed={!isSource}
            className={cx(primitives['focusRing'], css['btn'])}
            onClick={() => setSourceModeKey(null)}
          >
            {t('stage.diagram')}
          </button>
          <button
            type="button"
            data-testid="swarm-stage-mermaid-mode-source"
            aria-pressed={isSource}
            className={cx(primitives['focusRing'], css['btn'])}
            onClick={() => setSourceModeKey(artifactKey)}
          >
            {t('stage.source')}
          </button>
        </div>
        {!isSource ? (
          <div className={css['group']}>
            <button
              type="button"
              data-testid="swarm-stage-mermaid-zoom-out"
              aria-label={t('graph.zoomOut')}
              className={cx(primitives['focusRing'], css['btn'])}
              onClick={() => sendViewportAction('out')}
            >
              −
            </button>
            <button
              type="button"
              data-testid="swarm-stage-mermaid-zoom-reset"
              aria-label={t('graph.zoomReset')}
              className={cx(primitives['tabular'], primitives['focusRing'], css['btn'])}
              onClick={() => sendViewportAction('reset')}
            >
              {pct}
            </button>
            <button
              type="button"
              data-testid="swarm-stage-mermaid-zoom-in"
              aria-label={t('graph.zoomIn')}
              className={cx(primitives['focusRing'], css['btn'])}
              onClick={() => sendViewportAction('in')}
            >
              +
            </button>
          </div>
        ) : null}
        <div className={css['group']}>
          <button
            type="button"
            data-testid="swarm-stage-mermaid-copy"
            className={cx(primitives['focusRing'], css['btn'])}
            onClick={() => copy(state.source)}
          >
            {copyLabel}
          </button>
          <button
            type="button"
            data-testid="swarm-stage-mermaid-export-svg"
            disabled={currentSvg === null}
            className={cx(primitives['focusRing'], css['btn'])}
            onClick={exportSvg}
          >
            {t('stage.exportSvg')}
          </button>
        </div>
      </div>
      {isSource ? (
        <pre data-testid="swarm-stage-mermaid-source" className={css['sourceBox']}>
          <code>{state.source}</code>
        </pre>
      ) : null}
      <iframe
        ref={iframeRef}
        key={artifactKey}
        title={artifact.title}
        srcDoc={state.srcDoc}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        hidden={isSource}
        data-testid="swarm-stage-iframe"
        className={cx(css['frame'], isSource ? css['hiddenFrame'] : undefined)}
      />
    </div>
  )
}
