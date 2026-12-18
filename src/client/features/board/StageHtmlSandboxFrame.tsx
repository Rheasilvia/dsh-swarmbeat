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
  toBase64DataUrl,
  type ResolvedStageAsset,
} from './stage-content-url.ts'

export interface StageHtmlSandboxFrameProps {
  readonly swarmId: string
  readonly artifact: StageArtifactView
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch | undefined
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
      readonly isGltf?: boolean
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
  const resolved = new Map<string, ResolvedStageAsset>()
  await Promise.all(
    refs.map(async (assetPath) => {
      try {
        const assetUrl = buildStageContentUrl({
          swarmId,
          artifactId: artifact.id,
          asset: assetPath,
          revision: artifact.revision,
        })
        const resp = await fetchFn(assetUrl, { method: 'GET', cache: 'no-store', signal })
        if (!resp.ok) return
        const contentType = resp.headers.get('content-type') ?? 'application/octet-stream'
        const buffer = await resp.arrayBuffer()
        const isText = /text\/|javascript|json|svg/.test(contentType)
        resolved.set(assetPath, {
          dataUrl: toBase64DataUrl(buffer, contentType),
          contentType,
          ...(isText ? { text: new TextDecoder().decode(buffer) } : {}),
        })
      } catch {
        return
      }
    }),
  )
  return resolved
}

export function StageHtmlSandboxFrame({
  swarmId,
  artifact,
  t,
  fetchImpl = globalThis.fetch,
}: StageHtmlSandboxFrameProps) {
  const [retryNonce, setRetryNonce] = useState(0)
  const artifactKey = `${swarmId}:${artifact.id}:${String(artifact.revision)}:${String(retryNonce)}`
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const [state, setState] = useState<FrameLoadState>({ status: 'loading', key: artifactKey })
  const [offline3dKey, setOffline3dKey] = useState<string | null>(null)
  const contentUrl = buildStageContentUrl({
    swarmId,
    artifactId: artifact.id,
    revision: artifact.revision,
  })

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
            isGltf: artifact.target.toLowerCase().endsWith('.gltf'),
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
          setOffline3dKey(artifactKey)
          return
        }
        if (hasMessageType(event.data, 'swarm-stage-3d-ready') && state.modelBuffer !== undefined) {
          const copy = state.modelBuffer.slice(0)
          frameWindow.postMessage(
            { type: 'swarm-stage-3d-data', buffer: copy, isGltf: state.isGltf === true },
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
  }, [artifact.id, artifact.kind, artifact.revision, artifactKey, fetchImpl, state, swarmId])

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
  if (artifact.kind === 'model3d' && offline3dKey === artifactKey) {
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
