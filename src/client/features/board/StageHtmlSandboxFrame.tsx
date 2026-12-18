import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { StageArtifactView } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import css from './StageHtmlSandboxFrame.module.css'
import {
  buildVersionedStageUrl,
  resolveStageHttpErrorStatus,
  runStageFetch,
  StageDownloadLink,
  StageLoadingNotice,
  StageStatusNotice,
} from './StageNotice.tsx'
import {
  buildModel3dViewerSrcDoc,
  buildStageContentUrl,
  extractRelativeHtmlAssetRefs,
  hasStageMessageType,
  MAX_INLINE_ASSET_COUNT,
  MAX_INLINE_SINGLE_ASSET_BYTES,
  MAX_INLINE_TOTAL_BYTES,
  normalizeRelativeStageAssetRef,
  prepareSandboxedHtmlDocument,
  readBoundedResponseBuffer,
  resolveModel3dFormat,
  resolveSiblingAssets,
  type Model3dFormat,
  type ResolvedStageAsset,
} from './stage-content-url.ts'

export { MAX_INLINE_ASSET_COUNT, MAX_INLINE_SINGLE_ASSET_BYTES, MAX_INLINE_TOTAL_BYTES }

export const MAX_BRIDGE_CONCURRENCY = 6
export const MAX_BRIDGE_REQUEST_BUDGET = 64
export const MAX_BRIDGE_RESPONSE_BYTES = 4 * 1024 * 1024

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
  | { readonly status: 'ready'; readonly key: string; readonly srcDoc: string }

interface BridgeFetchMessage {
  readonly type: 'swarm-stage-fetch'
  readonly id: unknown
  readonly asset: string
  readonly method?: string
}

interface ModelPayloadRef {
  readonly key: string
  readonly buffer: ArrayBuffer
  readonly format: Model3dFormat
}

function isBridgeFetchMessage(data: unknown): data is BridgeFetchMessage {
  return (
    hasStageMessageType(data, 'swarm-stage-fetch') &&
    'id' in (data as BridgeFetchMessage) &&
    'asset' in (data as BridgeFetchMessage) &&
    typeof (data as BridgeFetchMessage).asset === 'string'
  )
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

function postBridgeRejection(
  target: Window,
  id: unknown,
  status: number,
  statusText: string,
): void {
  postFetchResult(target, id, {
    status,
    statusText,
    contentType: 'application/json',
    buffer: new ArrayBuffer(0),
  })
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
  const artifactId = artifact.id
  const artifactKind = artifact.kind
  const artifactRevision = artifact.revision
  const artifactTarget = artifact.target
  const artifactKey = `${swarmId}:${artifactId}:${String(artifactRevision)}:${String(effectiveNonce)}`
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const modelPayloadRef = useRef<ModelPayloadRef | null>(null)
  const tRef = useRef(t)
  useLayoutEffect(() => {
    tRef.current = t
  }, [t])

  const [state, setState] = useState<FrameLoadState>({ status: 'loading', key: artifactKey })
  const [offlineKey, setOfflineKey] = useState<string | null>(null)
  const [parseErrorKey, setParseErrorKey] = useState<string | null>(null)
  const contentUrl = buildVersionedStageUrl(swarmId, artifactId, artifactRevision, effectiveNonce)

  useEffect(() => {
    const controller = new AbortController()
    void runStageFetch(
      fetchImpl,
      contentUrl,
      controller.signal,
      (status) => setState({ status, key: artifactKey }),
      async (resp) => {
        if (!resp.ok) {
          setState({ status: resolveStageHttpErrorStatus(resp.status), key: artifactKey })
          return
        }
        if (artifactKind === 'model3d') {
          const modelBuffer = await resp.arrayBuffer()
          if (controller.signal.aborted) return
          const modelFormat = resolveModel3dFormat(artifactTarget)
          modelPayloadRef.current = { key: artifactKey, buffer: modelBuffer, format: modelFormat }
          const translate = tRef.current
          setState({
            status: 'ready',
            key: artifactKey,
            srcDoc: buildModel3dViewerSrcDoc({
              format: modelFormat,
              labels: {
                hint: translate('stage.3d.hint'),
                controlsLabel: translate('stage.3d.controlsLabel'),
                reset: translate('stage.3d.reset'),
                rotate: translate('stage.3d.rotate'),
                wireframe: translate('stage.3d.wireframe'),
                grid: translate('stage.3d.grid'),
                toggleBg: translate('stage.3d.toggleBg'),
                toggleAnim: translate('stage.3d.toggleAnim'),
              },
            }),
          })
          return
        }
        modelPayloadRef.current = null
        const html = await resp.text()
        if (controller.signal.aborted) return
        const refs = extractRelativeHtmlAssetRefs(html)
        const assets =
          refs.length > 0
            ? await resolveSiblingAssets(
                refs,
                swarmId,
                artifactId,
                artifactRevision,
                fetchImpl,
                controller.signal,
              )
            : new Map<string, ResolvedStageAsset>()
        if (!controller.signal.aborted) {
          setState({
            status: 'ready',
            key: artifactKey,
            srcDoc: prepareSandboxedHtmlDocument(html, assets),
          })
        }
      },
    )
    return () => controller.abort()
  }, [
    artifactId,
    artifactKind,
    artifactRevision,
    artifactTarget,
    artifactKey,
    contentUrl,
    fetchImpl,
    swarmId,
  ])

  useLayoutEffect(() => {
    const controller = new AbortController()
    let inFlight = 0
    let totalRequests = 0
    const expectedFormat = artifactKind === 'model3d' ? resolveModel3dFormat(artifactTarget) : null

    const handleMessage = (event: MessageEvent<unknown>): void => {
      const frameWindow = iframeRef.current?.contentWindow
      if (frameWindow == null || event.source !== frameWindow) return
      if (artifactKind === 'model3d') {
        if (hasStageMessageType(event.data, 'swarm-stage-3d-offline')) {
          setOfflineKey(artifactKey)
          return
        }
        if (hasStageMessageType(event.data, 'swarm-stage-3d-error')) {
          setParseErrorKey(artifactKey)
          return
        }
        const payload = modelPayloadRef.current
        if (
          hasStageMessageType(event.data, 'swarm-stage-3d-ready') &&
          payload !== null &&
          payload.key === artifactKey
        ) {
          const copy = payload.buffer.slice(0)
          frameWindow.postMessage(
            {
              type: 'swarm-stage-3d-data',
              buffer: copy,
              isGltf: payload.format === 'gltf',
              format: payload.format,
            },
            '*',
            [copy],
          )
          return
        }
      }
      if (!isBridgeFetchMessage(event.data)) return
      const msg = event.data
      if (artifactKind === 'model3d' && expectedFormat !== 'gltf') {
        postBridgeRejection(frameWindow, msg.id, 403, 'Forbidden')
        return
      }
      const method = msg.method === 'HEAD' ? 'HEAD' : 'GET'
      const normalizedAsset = normalizeRelativeStageAssetRef(msg.asset)
      if (normalizedAsset === null) {
        postBridgeRejection(frameWindow, msg.id, 403, 'Forbidden')
        return
      }
      if (totalRequests >= MAX_BRIDGE_REQUEST_BUDGET || inFlight >= MAX_BRIDGE_CONCURRENCY) {
        postBridgeRejection(frameWindow, msg.id, 429, 'Too Many Requests')
        return
      }
      inFlight += 1
      totalRequests += 1
      const assetUrl = buildStageContentUrl({
        swarmId,
        artifactId,
        asset: normalizedAsset,
        revision: artifactRevision,
      })
      void fetchImpl(assetUrl, { method, cache: 'no-store', signal: controller.signal })
        .then(async (resp) => {
          const bounded =
            method === 'HEAD'
              ? new ArrayBuffer(0)
              : await readBoundedResponseBuffer(resp, MAX_BRIDGE_RESPONSE_BYTES)
          if (controller.signal.aborted) return
          const targetWindow = iframeRef.current?.contentWindow
          if (targetWindow == null) return
          if (bounded === 'too-large') {
            postBridgeRejection(targetWindow, msg.id, 413, 'Payload Too Large')
            return
          }
          postFetchResult(targetWindow, msg.id, {
            status: resp.status,
            statusText: resp.statusText,
            contentType: resp.headers.get('content-type') ?? 'application/octet-stream',
            buffer: bounded,
          })
        })
        .catch(() => {
          if (controller.signal.aborted) return
          const targetWindow = iframeRef.current?.contentWindow
          if (targetWindow != null) {
            postFetchResult(targetWindow, msg.id, { error: 'Fetch failed' })
          }
        })
        .finally(() => {
          inFlight = Math.max(0, inFlight - 1)
        })
    }

    window.addEventListener('message', handleMessage)
    return () => {
      controller.abort()
      window.removeEventListener('message', handleMessage)
    }
  }, [artifactId, artifactKind, artifactRevision, artifactTarget, artifactKey, fetchImpl, swarmId])

  if (state.key !== artifactKey || state.status === 'loading') {
    return <StageLoadingNotice t={t} />
  }
  if (state.status === 'released' || state.status === 'missing' || state.status === 'error') {
    return (
      <StageStatusNotice
        kind={state.status}
        target={artifactTarget}
        t={t}
        onRetry={state.status === 'released' ? undefined : () => setRetryNonce((n) => n + 1)}
      />
    )
  }
  if (artifactKind === 'model3d' && (offlineKey === artifactKey || parseErrorKey === artifactKey)) {
    return (
      <StageStatusNotice
        kind={parseErrorKey === artifactKey ? 'error3d' : 'offline3d'}
        target={artifactTarget}
        t={t}
        onRetry={() => setRetryNonce((n) => n + 1)}
      >
        <StageDownloadLink
          href={contentUrl}
          target={artifactTarget}
          t={t}
          className={css['downloadLink']}
        />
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
