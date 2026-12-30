import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { StageArtifactView } from '@shared'
import { renderBoardMarkdown } from '@client/components/BoardMarkdown'
import { cx } from '@client/components/cx'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { StageCsvTable } from './StageCsvTable.tsx'
import css from './StageDocumentViewer.module.css'
import {
  buildVersionedStageUrl,
  resolveStageHttpErrorStatus,
  resolveStageProbeFetch,
  runStageFetch,
  StageCopyButton,
  StageLoadingNotice,
  StageStatusNotice,
} from '@client/features/stage/chrome/StageNotice'
import {
  MAX_STAGE_TEXT_PREVIEW_BYTES,
  parseDelimitedTable,
  readBoundedTextPreview,
  truncateStageTextPreview,
  tryParseJsonObject,
} from './parser.ts'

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
  artifactId,
  previewText,
  truncated,
  t,
  documentRenderers,
}: {
  readonly artifactId: string
  readonly previewText: string
  readonly truncated: boolean
  readonly t: Translate<SwarmLocaleKey>
  readonly documentRenderers?: StageDocumentRenderers | undefined
}) {
  const [rawArtifactId, setRawArtifactId] = useState<string | null>(null)
  const isRaw = rawArtifactId === artifactId

  const renderedMarkdown = useMemo(() => {
    const hostedMd = documentRenderers?.renderMarkdown?.(previewText)
    return hostedMd !== undefined && hostedMd !== null ? hostedMd : renderBoardMarkdown(previewText)
  }, [documentRenderers, previewText])

  return (
    <div className={cx(primitives['col'], css['docScroll'])}>
      <div className={css['mdToolbar']}>
        <div className={css['mdToolbarGroup']}>
          <button
            type="button"
            aria-pressed={!isRaw}
            className={cx(primitives['focusRing'], css['mdToolBtn'])}
            onClick={() => setRawArtifactId(null)}
          >
            {t('stage.preview')}
          </button>
          <button
            type="button"
            aria-pressed={isRaw}
            className={cx(primitives['focusRing'], css['mdToolBtn'])}
            onClick={() => setRawArtifactId(artifactId)}
          >
            {t('stage.source')}
          </button>
        </div>
        <StageCopyButton
          idleKey="stage.copy"
          getText={() => previewText}
          t={t}
          className={cx(primitives['focusRing'], css['mdToolBtn'])}
        />
      </div>
      {truncated ? (
        <output className={css['metaBanner']}>{t('stage.truncatedNotice')}</output>
      ) : null}
      {isRaw ? (
        <pre className={cx(primitives['mono'], css['rawPre'])}>{previewText}</pre>
      ) : (
        <article className={css['markdownDoc']}>{renderedMarkdown}</article>
      )}
    </div>
  )
}

type DocumentLoadState =
  | { readonly status: 'loading'; readonly key: string }
  | { readonly status: 'released'; readonly key: string }
  | { readonly status: 'missing'; readonly key: string }
  | { readonly status: 'error'; readonly key: string }
  | {
      readonly status: 'ready'
      readonly key: string
      readonly text?: string
      readonly textTruncated?: boolean
    }

function DataDocumentPreview({
  artifact,
  rawText,
  textTruncated,
  t,
  documentRenderers,
}: {
  readonly artifact: StageArtifactView
  readonly rawText: string
  readonly textTruncated: boolean
  readonly t: Translate<SwarmLocaleKey>
  readonly documentRenderers?: StageDocumentRenderers | undefined
}) {
  const artifactTarget = artifact.target
  const artifactTitle = artifact.title

  const prepared = useMemo(() => {
    const lower = artifactTarget.toLowerCase()
    const preview = truncateStageTextPreview(rawText)
    const truncated = textTruncated || preview.truncated

    if (lower.endsWith('.json')) {
      const parsed = truncated ? ({ ok: false } as const) : tryParseJsonObject(rawText)
      if (parsed.ok && parsed.isTreeData) {
        const treeNode = documentRenderers?.renderJson?.(
          parsed.value as object | unknown[],
          artifactTitle,
        )
        if (treeNode !== undefined && treeNode !== null) {
          return { mode: 'json-tree' as const, treeNode }
        }
        const pretty = truncateStageTextPreview(JSON.stringify(parsed.value, null, 2))
        return { mode: 'raw' as const, text: pretty.text, truncated: pretty.truncated }
      }
      const rawDisplay = parsed.ok
        ? truncateStageTextPreview(JSON.stringify(parsed.value, null, 2)).text
        : preview.text
      return {
        mode: 'json-raw' as const,
        text: rawDisplay,
        truncated,
        invalid: !truncated && !parsed.ok,
      }
    }

    const delimiter = lower.endsWith('.tsv') ? '\t' : ','
    const table = parseDelimitedTable(preview.text, delimiter)
    return { mode: 'table' as const, table, previewText: preview.text, truncated }
  }, [artifactTarget, artifactTitle, documentRenderers, rawText, textTruncated])

  if (prepared.mode === 'json-tree') {
    return (
      <div className={cx(primitives['col'], css['docScroll'])}>
        <div className={css['jsonTreeHost']}>{prepared.treeNode}</div>
      </div>
    )
  }
  if (
    prepared.mode === 'raw' ||
    prepared.mode === 'json-raw' ||
    (prepared.mode === 'table' && prepared.table.headers.length === 0)
  ) {
    const text = prepared.mode === 'table' ? prepared.previewText : prepared.text
    const banner =
      prepared.mode !== 'table' && prepared.truncated
        ? t('stage.truncatedNotice')
        : prepared.mode === 'json-raw' && prepared.invalid
          ? t('stage.invalidData')
          : null
    return (
      <div className={cx(primitives['col'], css['docScroll'])}>
        {banner !== null ? <output className={css['metaBanner']}>{banner}</output> : null}
        <pre className={cx(primitives['mono'], css['rawPre'])}>{text}</pre>
      </div>
    )
  }
  return (
    <StageCsvTable
      artifact={artifact}
      table={prepared.table}
      textTruncated={prepared.truncated}
      t={t}
    />
  )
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
  const artifactId = artifact.id
  const artifactRevision = artifact.revision
  const artifactKind = artifact.kind
  const artifactTarget = artifact.target
  const key = `${swarmId}:${artifactId}:${String(artifactRevision)}:${String(effectiveNonce)}`
  const probeFetch = resolveStageProbeFetch(fetchImpl)
  const isPdf = artifactKind === 'pdf'
  const fetchFn = isPdf ? probeFetch : (fetchImpl ?? globalThis.fetch)
  const hasFetchFn = typeof fetchFn === 'function'
  const [state, setState] = useState<DocumentLoadState>(() =>
    isPdf && !hasFetchFn ? { status: 'ready', key } : { status: 'loading', key },
  )
  const contentUrl = buildVersionedStageUrl(swarmId, artifactId, artifactRevision, effectiveNonce)

  useEffect(() => {
    if (!hasFetchFn) {
      return undefined
    }
    const controller = new AbortController()
    void runStageFetch(
      fetchFn,
      contentUrl,
      controller.signal,
      (status) => setState({ status, key }),
      async (resp) => {
        if (!isPdf && resp.status === 416) {
          const contentRange = resp.headers.get('content-range') ?? ''
          if (/\/0\s*$/u.test(contentRange)) {
            setState({ status: 'ready', key, text: '', textTruncated: false })
            return
          }
        }
        if (!resp.ok && resp.status !== 206) {
          setState({ status: resolveStageHttpErrorStatus(resp.status), key })
          return
        }
        if (isPdf) {
          setState({ status: 'ready', key })
          return
        }
        const preview = await readBoundedTextPreview(resp, MAX_STAGE_TEXT_PREVIEW_BYTES)
        if (!controller.signal.aborted) {
          setState({
            status: 'ready',
            key,
            text: preview.text,
            textTruncated: preview.truncated,
          })
        }
      },
      isPdf
        ? { method: 'HEAD' }
        : { headers: { Range: `bytes=0-${String(MAX_STAGE_TEXT_PREVIEW_BYTES - 1)}` } },
    )
    return () => controller.abort()
  }, [contentUrl, fetchFn, hasFetchFn, isPdf, key])

  if (isPdf && (!hasFetchFn || (state.key === key && state.status === 'ready'))) {
    return (
      <iframe
        key={key}
        title={artifact.title}
        src={contentUrl}
        referrerPolicy="no-referrer"
        className={css['pdfFrame']}
      />
    )
  }
  if (!isPdf && !hasFetchFn) {
    return (
      <StageStatusNotice
        kind="error"
        target={artifactTarget}
        t={t}
        onRetry={() => setRetryNonce((n) => n + 1)}
      />
    )
  }
  if (state.key !== key || state.status === 'loading') {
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
  const rawText = state.text ?? ''
  const fetchTruncated = state.textTruncated ?? false
  if (artifactKind === 'markdown') {
    const preview =
      rawText.length > MAX_STAGE_TEXT_PREVIEW_BYTES
        ? truncateStageTextPreview(rawText)
        : { text: rawText, truncated: false }
    return (
      <MarkdownPreviewBody
        artifactId={artifactId}
        previewText={preview.text}
        truncated={fetchTruncated || preview.truncated}
        t={t}
        documentRenderers={documentRenderers}
      />
    )
  }
  if (artifactKind === 'code') {
    const preview =
      rawText.length > MAX_STAGE_TEXT_PREVIEW_BYTES
        ? truncateStageTextPreview(rawText)
        : { text: rawText, truncated: false }
    return (
      <div className={cx(primitives['col'], css['docScroll'])}>
        {fetchTruncated || preview.truncated ? (
          <output className={css['metaBanner']}>{t('stage.truncatedNotice')}</output>
        ) : null}
        <pre className={cx(primitives['mono'], css['rawPre'])}>{preview.text}</pre>
      </div>
    )
  }
  return (
    <DataDocumentPreview
      key={artifactId}
      artifact={artifact}
      rawText={rawText}
      textTruncated={fetchTruncated}
      t={t}
      documentRenderers={documentRenderers}
    />
  )
}
