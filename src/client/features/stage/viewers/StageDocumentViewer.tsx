import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { StageArtifactView } from '@shared'
import { renderBoardMarkdown } from '@client/components/BoardMarkdown'
import { cx } from '@client/components/cx'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import {
  StageCodeViewer,
  type StageCodeMetaActions,
  type StageCodeRendererInput,
  type StageCodeScrollNavigation,
} from './StageCodeViewer.tsx'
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

export type { StageCodeMetaActions, StageCodeRendererInput, StageCodeScrollNavigation }

export interface StageDocumentRenderers {
  readonly renderMarkdown?: ((text: string) => ReactNode | null) | undefined
  readonly renderJson?: ((data: object | unknown[], label: string) => ReactNode | null) | undefined
  readonly renderCode?: ((input: StageCodeRendererInput) => ReactNode | null) | undefined
}

export interface StageDocumentViewerProps {
  readonly swarmId: string
  readonly artifact: StageArtifactView
  readonly t: Translate<SwarmLocaleKey>
  readonly compact?: boolean | undefined
  readonly codeWrap?: boolean | undefined
  readonly onToggleCodeWrap?: (() => void) | undefined
  readonly onCodeMetaChange?: ((meta: StageCodeMetaActions | null) => void) | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly documentRenderers?: StageDocumentRenderers | undefined
  readonly refreshNonce?: number | undefined
}

function MarkdownPreviewBody({
  artifactId,
  artifactTarget,
  resetKey,
  previewText,
  truncated,
  codeWrap,
  onToggleCodeWrap,
  t,
  documentRenderers,
}: {
  readonly artifactId: string
  readonly artifactTarget: string
  readonly resetKey: string
  readonly previewText: string
  readonly truncated: boolean
  readonly codeWrap: boolean
  readonly onToggleCodeWrap: () => void
  readonly t: Translate<SwarmLocaleKey>
  readonly documentRenderers?: StageDocumentRenderers | undefined
}) {
  const [rawArtifactId, setRawArtifactId] = useState<string | null>(null)
  const [sourceFallback, setSourceFallback] = useState(true)
  const isRaw = rawArtifactId === artifactId
  const toolBtnCls = cx(primitives['focusRing'], css['mdToolBtn'])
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
            className={toolBtnCls}
            onClick={() => setRawArtifactId(null)}
          >
            {t('stage.preview')}
          </button>
          <button
            type="button"
            aria-pressed={isRaw}
            className={toolBtnCls}
            onClick={() => setRawArtifactId(artifactId)}
          >
            {t('stage.source')}
          </button>
        </div>
        <div className={css['mdToolbarGroup']}>
          {isRaw ? (
            <button
              type="button"
              aria-pressed={codeWrap}
              title={codeWrap ? t('stage.codeUnwrap') : t('stage.codeWrap')}
              className={toolBtnCls}
              onClick={onToggleCodeWrap}
            >
              {t('stage.wrap')}
            </button>
          ) : null}
          {!isRaw || sourceFallback ? (
            <StageCopyButton
              idleKey="stage.copy"
              getText={() => previewText}
              t={t}
              className={toolBtnCls}
            />
          ) : null}
        </div>
      </div>
      {truncated ? (
        <output className={css['metaBanner']}>{t('stage.truncatedNotice')}</output>
      ) : null}
      {isRaw ? (
        <StageCodeViewer
          resetKey={`${resetKey}:md-raw`}
          artifactId={artifactId}
          code={previewText}
          path={artifactTarget}
          partial={truncated}
          wrap={codeWrap}
          t={t}
          renderCode={documentRenderers?.renderCode}
          onFallbackChange={setSourceFallback}
        />
      ) : (
        <article className={css['markdownDoc']}>{renderedMarkdown}</article>
      )}
    </div>
  )
}

type DocumentLoadState =
  | { readonly status: 'loading' | 'released' | 'missing' | 'error'; readonly key: string }
  | {
      readonly status: 'ready'
      readonly key: string
      readonly text?: string
      readonly textTruncated?: boolean
    }

function DataDocumentPreview({
  artifact,
  resetKey,
  rawText,
  textTruncated,
  codeWrap,
  onCodeMetaChange,
  t,
  documentRenderers,
}: {
  readonly artifact: StageArtifactView
  readonly resetKey: string
  readonly rawText: string
  readonly textTruncated: boolean
  readonly codeWrap: boolean
  readonly onCodeMetaChange?: ((meta: StageCodeMetaActions | null) => void) | undefined
  readonly t: Translate<SwarmLocaleKey>
  readonly documentRenderers?: StageDocumentRenderers | undefined
}) {
  const { target: artifactTarget, title: artifactTitle } = artifact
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
      return {
        mode: 'json-raw' as const,
        text: parsed.ok
          ? truncateStageTextPreview(JSON.stringify(parsed.value, null, 2)).text
          : preview.text,
        truncated,
        invalid: !truncated && !parsed.ok,
      }
    }
    const table = parseDelimitedTable(preview.text, lower.endsWith('.tsv') ? '\t' : ',')
    return { mode: 'table' as const, table, previewText: preview.text, truncated }
  }, [artifactTarget, artifactTitle, documentRenderers, rawText, textTruncated])

  if (prepared.mode === 'json-tree') {
    return (
      <div className={cx(primitives['col'], css['docScroll'])}>
        <div className={css['jsonTreeHost']}>{prepared.treeNode}</div>
      </div>
    )
  }
  if (prepared.mode !== 'table' || prepared.table.headers.length === 0) {
    const text = prepared.mode === 'table' ? prepared.previewText : prepared.text
    const isTruncated = prepared.mode !== 'table' && prepared.truncated
    const banner = isTruncated
      ? t('stage.truncatedNotice')
      : prepared.mode === 'json-raw' && prepared.invalid
        ? t('stage.invalidData')
        : null
    return (
      <div className={cx(primitives['col'], primitives['minW0'], css['codeFrame'])}>
        {banner !== null ? <output className={css['metaBanner']}>{banner}</output> : null}
        <StageCodeViewer
          resetKey={`${resetKey}:data-raw`}
          artifactId={artifact.id}
          code={text}
          path={artifactTarget}
          partial={isTruncated}
          wrap={codeWrap}
          t={t}
          renderCode={documentRenderers?.renderCode}
          reportMetaActions
          onCodeMetaChange={onCodeMetaChange}
        />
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

export function StageDocumentViewer(props: StageDocumentViewerProps) {
  const {
    swarmId,
    artifact,
    t,
    compact = false,
    codeWrap,
    onToggleCodeWrap,
    onCodeMetaChange,
    fetchImpl,
    documentRenderers,
    refreshNonce = 0,
  } = props
  const [retryNonce, setRetryNonce] = useState(0)
  const [localWrap, setLocalWrap] = useState(false)
  const effectiveWrap = codeWrap ?? localWrap
  const toggleWrap = onToggleCodeWrap ?? (() => setLocalWrap((prev) => !prev))
  const effectiveNonce = retryNonce + refreshNonce
  const { id, revision, kind, target } = artifact
  const key = `${swarmId}:${id}:${String(revision)}:${String(effectiveNonce)}`
  const isPdf = kind === 'pdf'
  const fetchFn = isPdf ? resolveStageProbeFetch(fetchImpl) : (fetchImpl ?? globalThis.fetch)
  const hasFetchFn = typeof fetchFn === 'function'
  const [state, setState] = useState<DocumentLoadState>(() =>
    isPdf && !hasFetchFn ? { status: 'ready', key } : { status: 'loading', key },
  )
  const contentUrl = buildVersionedStageUrl(swarmId, id, revision, effectiveNonce)

  useEffect(() => {
    if (!hasFetchFn) return undefined
    const controller = new AbortController()
    void runStageFetch(
      fetchFn,
      contentUrl,
      controller.signal,
      (status) => setState({ status, key }),
      async (resp) => {
        if (
          !isPdf &&
          resp.status === 416 &&
          /\/0\s*$/u.test(resp.headers.get('content-range') ?? '')
        ) {
          setState({ status: 'ready', key, text: '', textTruncated: false })
          return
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
          setState({ status: 'ready', key, text: preview.text, textTruncated: preview.truncated })
        }
      },
      isPdf
        ? { method: 'HEAD' }
        : { headers: { Range: `bytes=0-${String(MAX_STAGE_TEXT_PREVIEW_BYTES - 1)}` } },
    )
    return () => controller.abort()
  }, [contentUrl, fetchFn, hasFetchFn, isPdf, key])

  const retry = () => setRetryNonce((n) => n + 1)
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
    return <StageStatusNotice kind="error" target={target} t={t} onRetry={retry} />
  }
  if (state.key !== key || state.status === 'loading') return <StageLoadingNotice t={t} />
  if (state.status !== 'ready') {
    return (
      <StageStatusNotice
        kind={state.status}
        target={target}
        t={t}
        onRetry={state.status === 'released' ? undefined : retry}
      />
    )
  }
  const rawText = state.text ?? ''
  const fetchTruncated = state.textTruncated ?? false
  if (kind === 'markdown' || kind === 'code') {
    const preview =
      rawText.length > MAX_STAGE_TEXT_PREVIEW_BYTES
        ? truncateStageTextPreview(rawText)
        : { text: rawText, truncated: false }
    const truncated = fetchTruncated || preview.truncated
    if (kind === 'markdown') {
      return (
        <MarkdownPreviewBody
          artifactId={id}
          artifactTarget={target}
          resetKey={key}
          previewText={preview.text}
          truncated={truncated}
          codeWrap={effectiveWrap}
          onToggleCodeWrap={toggleWrap}
          t={t}
          documentRenderers={documentRenderers}
        />
      )
    }
    return (
      <div className={cx(primitives['col'], primitives['minW0'], css['codeFrame'])}>
        {truncated ? (
          <output className={css['metaBanner']}>{t('stage.truncatedNotice')}</output>
        ) : null}
        <StageCodeViewer
          resetKey={key}
          artifactId={id}
          code={preview.text}
          path={target}
          partial={truncated}
          compact={compact}
          wrap={effectiveWrap}
          onToggleWrap={toggleWrap}
          t={t}
          renderCode={documentRenderers?.renderCode}
          reportMetaActions
          onCodeMetaChange={onCodeMetaChange}
        />
      </div>
    )
  }
  return (
    <DataDocumentPreview
      key={id}
      artifact={artifact}
      resetKey={key}
      rawText={rawText}
      textTruncated={fetchTruncated}
      codeWrap={effectiveWrap}
      onCodeMetaChange={onCodeMetaChange}
      t={t}
      documentRenderers={documentRenderers}
    />
  )
}
