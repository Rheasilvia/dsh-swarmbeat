import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useRef, useState } from 'react'
import type { StageArtifactView } from '@shared'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import css from './StageHtmlSandboxFrame.module.css'
import { StageStatusNotice } from './StageNotice.tsx'
import overviewCss from './SwarmOverviewPane.module.css'
import {
  buildModel3dViewerSrcDoc,
  buildStageContentUrl,
  extractRelativeHtmlAssetRefs,
  normalizeRelativeStageAssetRef,
  prepareSandboxedHtmlDocument,
  resolveModel3dFormat,
  toBase64DataUrl,
  type Model3dFormat,
  type ResolvedStageAsset,
} from './stage-content-url.ts'

export const MAX_INLINE_ASSET_COUNT = 24
export const MAX_INLINE_SINGLE_ASSET_BYTES = 512 * 1024
export const MAX_INLINE_TOTAL_BYTES = 2 * 1024 * 1024

export interface StageHtmlSandboxFrameProps {
  readonly swarmId: string
  readonly artifact: StageArtifactView
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch | undefined
  readonly refreshNonce?: number | undefined
}

type FrameLoadState =
  | { readonly status: 'loading'; readonly key: string }
  | { readonly status: 'released'; readonly key: string }
  | { readonly status: 'missing'; readonly key: string }
  | { readonly status: 'error'; readonly key: string }
  | {
      readonly status: 'ready'
      readonly key: string
      readonly srcDoc: string
      readonly modelBuffer?: ArrayBuffer
      readonly modelFormat?: Model3dFormat
    }

interface BridgeFetchMessage {
  readonly type: 'swarm-stage-fetch'
  readonly id: unknown
  readonly asset: string
  readonly method?: string
}

function isBridgeFetchMessage(data: unknown): data is BridgeFetchMessage {
  return (
    typeof data === 'object' &&
    data !== null &&
    'type' in data &&
    data.type === 'swarm-stage-fetch' &&
    'id' in data &&
    'asset' in data &&
    typeof data.asset === 'string'
  )
}

function hasMessageType(data: unknown, expected: string): boolean {
  return typeof data === 'object' && data !== null && 'type' in data && data.type === expected
}

function postFetchResult(
  target: Window,
  id: unknown,
  payload:
    | {
        readonly status: number
        readonly statusText: string
        readonly contentType: string
        readonly buffer: ArrayBuffer
      }
    | { readonly error: string },
): void {
  const transfer = 'buffer' in payload ? [payload.buffer] : []
  target.postMessage({ type: 'swarm-stage-fetch-result', id, ...payload }, '*', transfer)
}

async function resolveSiblingAssets(
  refs: readonly string[],
  swarmId: string,
  artifact: StageArtifactView,
  fetchFn: typeof fetch,
  signal: AbortSignal,
): Promise<Map<string, ResolvedStageAsset>> {
  const limitedRefs = refs.slice(0, MAX_INLINE_ASSET_COUNT)
  const fetched = await Promise.all(
    limitedRefs.map(async (assetPath) => {
      try {
        const assetUrl = buildStageContentUrl({
          swarmId,
          artifactId: artifact.id,
          asset: assetPath,
          revision: artifact.revision,
        })
        const resp = await fetchFn(assetUrl, { method: 'GET', cache: 'no-store', signal })
        if (!resp.ok) return null
        const headerLen = Number(resp.headers.get('content-length') ?? '0')
        if (Number.isFinite(headerLen) && headerLen > MAX_INLINE_SINGLE_ASSET_BYTES) return null
        const buffer = await resp.arrayBuffer()
        if (buffer.byteLength > MAX_INLINE_SINGLE_ASSET_BYTES) return null
        const contentType = resp.headers.get('content-type') ?? 'application/octet-stream'
        return { assetPath, buffer, contentType }
      } catch {
        return null
      }
    }),
  )
  const resolved = new Map<string, ResolvedStageAsset>()
  let totalBytes = 0
  for (const item of fetched) {
    if (item === null) continue
    if (totalBytes + item.buffer.byteLength > MAX_INLINE_TOTAL_BYTES) continue
    totalBytes += item.buffer.byteLength
    const isText = /text\/|javascript|json|svg/.test(item.contentType)
    resolved.set(item.assetPath, {
      dataUrl: toBase64DataUrl(item.buffer, item.contentType),
      contentType: item.contentType,
      ...(isText ? { text: new TextDecoder().decode(item.buffer) } : {}),
    })
  }
  return resolved
}

export function StageHtmlSandboxFrame({
  swarmId,
  artifact,
  t,
  fetchImpl = globalThis.fetch,
  refreshNonce = 0,
}: StageHtmlSandboxFrameProps) {
  const [retryNonce, setRetryNonce] = useState(0)
  const effectiveNonce = retryNonce + refreshNonce
  const artifactKey = `${swarmId}:${artifact.id}:${String(artifact.revision)}:${String(effectiveNonce)}`
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const [state, setState] = useState<FrameLoadState>({ status: 'loading', key: artifactKey })
  const [offlineKey, setOfflineKey] = useState<string | null>(null)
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
        if (artifact.kind === 'model3d') {
          const modelBuffer = await resp.arrayBuffer()
          if (controller.signal.aborted) return
          setState({
            status: 'ready',
            key: artifactKey,
            srcDoc: buildModel3dViewerSrcDoc(),
            modelBuffer,
            modelFormat: resolveModel3dFormat(artifact.target),
          })
          return
        }
        const html = await resp.text()
        if (controller.signal.aborted) return
        const refs = extractRelativeHtmlAssetRefs(html)
        const assets =
          refs.length > 0
            ? await resolveSiblingAssets(refs, swarmId, artifact, fetchImpl, controller.signal)
            : new Map<string, ResolvedStageAsset>()
        if (!controller.signal.aborted) {
          setState({
            status: 'ready',
            key: artifactKey,
            srcDoc: prepareSandboxedHtmlDocument(html, assets),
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
  }, [artifact, artifactKey, contentUrl, fetchImpl, swarmId])

  useEffect(() => {
    if (state.status !== 'ready' || state.key !== artifactKey) return undefined
    const controller = new AbortController()
    const handleMessage = (event: MessageEvent<unknown>): void => {
      const frameWindow = iframeRef.current?.contentWindow
      if (frameWindow == null || event.source !== frameWindow) return
      if (artifact.kind === 'model3d') {
        if (hasMessageType(event.data, 'swarm-stage-3d-offline')) {
          setOfflineKey(artifactKey)
          return
        }
        if (hasMessageType(event.data, 'swarm-stage-3d-ready') && state.modelBuffer !== undefined) {
          const copy = state.modelBuffer.slice(0)
          const modelFormat = state.modelFormat ?? resolveModel3dFormat(artifact.target)
          frameWindow.postMessage(
            {
              type: 'swarm-stage-3d-data',
              buffer: copy,
              isGltf: modelFormat === 'gltf',
              format: modelFormat,
            },
            '*',
            [copy],
          )
          return
        }
      }
      if (!isBridgeFetchMessage(event.data)) return
      const msg = event.data
      const method = msg.method === 'HEAD' ? 'HEAD' : 'GET'
      const normalizedAsset = normalizeRelativeStageAssetRef(msg.asset)
      if (normalizedAsset === null) {
        postFetchResult(frameWindow, msg.id, {
          status: 403,
          statusText: 'Forbidden',
          contentType: 'application/json',
          buffer: new ArrayBuffer(0),
        })
        return
      }
      const assetUrl = buildStageContentUrl({
        swarmId,
        artifactId: artifact.id,
        asset: normalizedAsset,
        revision: artifact.revision,
      })
      void fetchImpl(assetUrl, { method, cache: 'no-store', signal: controller.signal })
        .then(async (resp) => {
          const buffer = method === 'HEAD' ? new ArrayBuffer(0) : await resp.arrayBuffer()
          if (controller.signal.aborted) return
          const targetWindow = iframeRef.current?.contentWindow
          if (targetWindow != null) {
            postFetchResult(targetWindow, msg.id, {
              status: resp.status,
              statusText: resp.statusText,
              contentType: resp.headers.get('content-type') ?? 'application/octet-stream',
              buffer,
            })
          }
        })
        .catch(() => {
          if (controller.signal.aborted) return
          const targetWindow = iframeRef.current?.contentWindow
          if (targetWindow != null) {
            postFetchResult(targetWindow, msg.id, { error: 'Fetch failed' })
          }
        })
    }
    window.addEventListener('message', handleMessage)
    return () => {
      controller.abort()
      window.removeEventListener('message', handleMessage)
    }
  }, [
    artifact.id,
    artifact.kind,
    artifact.revision,
    artifact.target,
    artifactKey,
    fetchImpl,
    state,
    swarmId,
  ])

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
  if (artifact.kind === 'model3d' && offlineKey === artifactKey) {
    const clean = artifact.target.trim().replaceAll('\\', '/')
    const name = clean.slice(clean.lastIndexOf('/') + 1)
    return (
      <StageStatusNotice kind="offline3d" target={artifact.target} t={t}>
        <a
          href={contentUrl}
          download={name}
          data-testid="swarm-stage-download"
          className={cx(
            primitives['pill'],
            primitives['focusRing'],
            overviewCss['subCardActionBtn'],
            css['downloadLink'],
          )}
        >
          {t('stage.download')}
        </a>
      </StageStatusNotice>
    )
  }
  return (
    <iframe
      ref={iframeRef}
      key={artifactKey}
      title={artifact.title}
      srcDoc={state.srcDoc}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      data-testid="swarm-stage-iframe"
      className={css['frame']}
    />
  )
}
