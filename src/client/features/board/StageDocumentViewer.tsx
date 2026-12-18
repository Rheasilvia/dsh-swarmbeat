import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useState, type ReactNode } from 'react'
import type { StageArtifactView } from '@shared'
import { renderBoardMarkdown } from '@client/components/BoardMarkdown'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { useClipboardCopy } from '@client/hooks/useClipboardCopy'
import { StageCsvTable } from './StageCsvTable.tsx'
import css from './StageDocumentViewer.module.css'
import { resolveStageProbeFetch, StageStatusNotice } from './StageNotice.tsx'
import { buildStageContentUrl } from './stage-content-url.ts'
import {
  MAX_STAGE_TEXT_PREVIEW_BYTES,
  parseDelimitedTable,
  truncateStageTextPreview,
  tryParseJsonObject,
} from './stage-data-parser.ts'

export interface StageDocumentRenderers {
  readonly renderMarkdown?: ((text: string) => ReactNode | null) | undefined
  readonly renderJson?: ((data: object | unknown[], label: string) => ReactNode | null) | undefined
}

export interface StageDocumentViewerProps {
  readonly swarmId: string
  readonly artifact: StageArtifactView
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch | undefined
  readonly documentRenderers?: StageDocumentRenderers | undefined
  readonly refreshNonce?: number | undefined
}

function MarkdownPreviewBody({
  artifact,
  previewText,
  truncated,
  t,
  documentRenderers,
}: {
  readonly artifact: StageArtifactView
  readonly previewText: string
  readonly truncated: boolean
  readonly t: Translate<SwarmLocaleKey>
  readonly documentRenderers?: StageDocumentRenderers | undefined
}) {
  const [rawArtifactId, setRawArtifactId] = useState<string | null>(null)
  const { status: copyStatus, copy } = useClipboardCopy()
  const isRaw = rawArtifactId === artifact.id

  const hostedMd = isRaw ? null : documentRenderers?.renderMarkdown?.(previewText)
  const copyLabel =
    copyStatus === 'copied'
      ? t('stage.copied')
      : copyStatus === 'failed'
        ? t('stage.copyFailed')
        : t('stage.copy')

  return (
    <div className={cx(primitives['col'], css['docScroll'])}>
      <div data-testid="swarm-stage-md-toolbar" className={css['mdToolbar']}>
        <div className={css['mdToolbarGroup']}>
          <button
            type="button"
            data-testid="swarm-stage-md-mode-preview"
            aria-pressed={!isRaw}
            className={cx(primitives['focusRing'], css['mdToolBtn'])}
            onClick={() => setRawArtifactId(null)}
          >
            {t('stage.preview')}
          </button>
          <button
            type="button"
            data-testid="swarm-stage-md-mode-raw"
            aria-pressed={isRaw}
            className={cx(primitives['focusRing'], css['mdToolBtn'])}
            onClick={() => setRawArtifactId(artifact.id)}
          >
            {t('stage.source')}
          </button>
        </div>
        <button
          type="button"
          data-testid="swarm-stage-md-copy"
          className={cx(primitives['focusRing'], css['mdToolBtn'])}
          onClick={() => copy(previewText)}
        >
          {copyLabel}
        </button>
      </div>
      {truncated ? (
        <output className={css['metaBanner']}>{t('stage.truncatedNotice')}</output>
      ) : null}
      {isRaw ? (
        <pre data-testid="swarm-stage-md-raw" className={cx(primitives['mono'], css['rawPre'])}>
          {previewText}
        </pre>
      ) : (
        <article data-testid="swarm-stage-markdown" className={css['markdownDoc']}>
          {hostedMd !== undefined && hostedMd !== null
            ? hostedMd
            : renderBoardMarkdown(previewText)}
        </article>
      )}
    </div>
  )
}

type DocumentLoadState =
  | { readonly status: 'loading'; readonly key: string }
  | { readonly status: 'released'; readonly key: string }
  | { readonly status: 'missing'; readonly key: string }
  | { readonly status: 'error'; readonly key: string }
  | { readonly status: 'ready'; readonly key: string; readonly text?: string }

function renderDataDocument(
  artifact: StageArtifactView,
  rawText: string,
  t: Translate<SwarmLocaleKey>,
  documentRenderers?: StageDocumentRenderers,
): ReactNode {
  const lower = artifact.target.toLowerCase()
  const preview = truncateStageTextPreview(rawText)

  if (lower.endsWith('.json')) {
    const parsed = preview.truncated ? ({ ok: false } as const) : tryParseJsonObject(rawText)
    if (parsed.ok && parsed.isTreeData) {
      const treeNode = documentRenderers?.renderJson?.(
        parsed.value as object | unknown[],
        artifact.title,
      )
      if (treeNode !== undefined && treeNode !== null) {
        return (
          <div className={cx(primitives['col'], css['docScroll'])}>
            <div data-testid="swarm-stage-json-tree" className={css['jsonTreeHost']}>
              {treeNode}
            </div>
          </div>
        )
      }
      const pretty = truncateStageTextPreview(JSON.stringify(parsed.value, null, 2))
      return (
        <div className={cx(primitives['col'], css['docScroll'])}>
          {pretty.truncated ? (
            <output className={css['metaBanner']}>{t('stage.truncatedNotice')}</output>
          ) : null}
          <pre data-testid="swarm-stage-json-raw" className={cx(primitives['mono'], css['rawPre'])}>
            {pretty.text}
          </pre>
        </div>
      )
    }
    const rawDisplay = parsed.ok
      ? truncateStageTextPreview(JSON.stringify(parsed.value, null, 2)).text
      : preview.text
    const banner = preview.truncated
      ? t('stage.truncatedNotice')
      : parsed.ok
        ? null
        : t('stage.invalidData')
    return (
      <div className={cx(primitives['col'], css['docScroll'])}>
        {banner !== null ? <output className={css['metaBanner']}>{banner}</output> : null}
        <pre data-testid="swarm-stage-json-raw" className={cx(primitives['mono'], css['rawPre'])}>
          {rawDisplay}
        </pre>
      </div>
    )
  }

  const delimiter = lower.endsWith('.tsv') ? '\t' : ','
  const table = parseDelimitedTable(preview.text, delimiter)
  if (table.headers.length === 0) {
    return (
      <div className={cx(primitives['col'], css['docScroll'])}>
        <pre data-testid="swarm-stage-json-raw" className={cx(primitives['mono'], css['rawPre'])}>
          {preview.text}
        </pre>
      </div>
    )
  }

  return <StageCsvTable artifact={artifact} table={table} textTruncated={preview.truncated} t={t} />
}

export function StageDocumentViewer({
  swarmId,
  artifact,
  t,
  fetchImpl,
  documentRenderers,
  refreshNonce = 0,
}: StageDocumentViewerProps) {
  const [retryNonce, setRetryNonce] = useState(0)
  const effectiveNonce = retryNonce + refreshNonce
  const key = `${swarmId}:${artifact.id}:${String(artifact.revision)}:${String(effectiveNonce)}`
  const probeFetch = resolveStageProbeFetch(fetchImpl)
  const isPdf = artifact.kind === 'pdf'
  const fetchFn = isPdf ? probeFetch : (fetchImpl ?? globalThis.fetch)
  const hasFetchFn = typeof fetchFn === 'function'
  const [state, setState] = useState<DocumentLoadState>(() =>
    isPdf && !hasFetchFn ? { status: 'ready', key } : { status: 'loading', key },
  )
  const baseContentUrl = buildStageContentUrl({
    swarmId,
    artifactId: artifact.id,
    revision: artifact.revision,
  })
  const contentUrl =
    effectiveNonce > 0 ? `${baseContentUrl}&r=${String(effectiveNonce)}` : baseContentUrl

  useEffect(() => {
    if (!hasFetchFn) {
      return undefined
    }
    const controller = new AbortController()
    const run = async (): Promise<void> => {
      try {
        const resp = await fetchFn(contentUrl, {
          method: isPdf ? 'HEAD' : 'GET',
          cache: 'no-store',
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        if (resp.status === 410) {
          setState({ status: 'released', key })
          return
        }
        if (resp.status === 404) {
          setState({ status: 'missing', key })
          return
        }
        if (!resp.ok) {
          setState({ status: 'error', key })
          return
        }
        if (isPdf) {
          setState({ status: 'ready', key })
          return
        }
        const text = await resp.text()
        if (controller.signal.aborted) return
        setState({ status: 'ready', key, text })
      } catch {
        if (!controller.signal.aborted) {
          setState({ status: 'error', key })
        }
      }
    }
    void run()
    return () => controller.abort()
  }, [contentUrl, fetchFn, hasFetchFn, isPdf, key])

  if (isPdf && (!hasFetchFn || (state.key === key && state.status === 'ready'))) {
    return (
      <iframe
        key={key}
        title={artifact.title}
        src={contentUrl}
        referrerPolicy="no-referrer"
        data-testid="swarm-stage-pdf-frame"
        className={css['pdfFrame']}
      />
    )
  }
  if (!isPdf && !hasFetchFn) {
    return (
      <StageStatusNotice
        kind="error"
        target={artifact.target}
        t={t}
        onRetry={() => setRetryNonce((n) => n + 1)}
      />
    )
  }
  if (state.key !== key || state.status === 'loading') {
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
  const rawText = state.text ?? ''
  if (artifact.kind === 'markdown') {
    const preview =
      rawText.length > MAX_STAGE_TEXT_PREVIEW_BYTES
        ? truncateStageTextPreview(rawText)
        : { text: rawText, truncated: false }
    return (
      <MarkdownPreviewBody
        artifact={artifact}
        previewText={preview.text}
        truncated={preview.truncated}
        t={t}
        documentRenderers={documentRenderers}
      />
    )
  }
  return renderDataDocument(artifact, rawText, t, documentRenderers)
}
