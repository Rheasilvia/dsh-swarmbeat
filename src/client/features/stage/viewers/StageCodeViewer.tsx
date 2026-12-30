import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { cx } from '@client/components/cx'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import css from './StageCodeViewer.module.css'
import { StageDiffBar } from './StageDiffBar.tsx'
import { classifyDiffLines, isUnifiedDiffPath, parseUnifiedDiff } from './diff.ts'

export interface StageCodeScrollNavigation {
  readonly revealLine: (line: number) => void
  readonly restoreScroll: (top: number) => void
}

export interface StageCodeRendererInput {
  readonly code: string
  readonly path?: string | undefined
  readonly wrap?: boolean | undefined
  readonly partial?: boolean | undefined
  readonly scrollportRef?:
    ((scrollport: HTMLElement | null, navigation?: StageCodeScrollNavigation) => void) | undefined
  readonly onLoadFailure?: (() => void) | undefined
  readonly fallback?: ReactNode | undefined
}

export interface StageCodeMetaActions {
  readonly artifactId: string
  readonly showWrap: boolean
  readonly getCopyText: (() => string) | null
}

function FallbackCodeView({
  code,
  path,
  wrap,
  label,
  scrollportRef,
  onActiveChange,
}: {
  readonly code: string
  readonly path?: string | undefined
  readonly wrap: boolean
  readonly label: string
  readonly scrollportRef: (el: HTMLElement | null, nav?: StageCodeScrollNavigation) => void
  readonly onActiveChange?: ((active: boolean) => void) | undefined
}) {
  const scrollerRef = useRef<HTMLElement | null>(null)
  const [revealedLine, setRevealedLine] = useState<number | null>(null)
  const isDiff = isUnifiedDiffPath(path)
  const lines = useMemo(() => code.split('\n'), [code])
  const diffKinds = useMemo(() => classifyDiffLines(lines, isDiff), [isDiff, lines])

  const revealLine = useCallback((lineNo: number) => {
    setRevealedLine(lineNo)
    const row = scrollerRef.current?.querySelector(`[data-line="${String(lineNo)}"]`)
    if (row instanceof HTMLElement && typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'center' })
    }
  }, [])

  const restoreScroll = useCallback((top: number) => {
    if (scrollerRef.current !== null) scrollerRef.current.scrollTop = top
  }, [])

  useLayoutEffect(() => {
    onActiveChange?.(true)
    return () => onActiveChange?.(false)
  }, [onActiveChange])

  useLayoutEffect(() => {
    scrollportRef(scrollerRef.current, { revealLine, restoreScroll })
    return () => scrollportRef(null)
  }, [restoreScroll, revealLine, scrollportRef])

  return (
    <section
      ref={scrollerRef}
      aria-label={label}
      className={cx(primitives['mono'], primitives['focusRingInset'], css['fallbackCode'])}
    >
      {lines.map((line, index) => {
        const lineNo = index + 1
        const diffKind = diffKinds[index] ?? 'plain'
        return (
          <div
            key={lineNo}
            data-line={lineNo}
            data-diff={diffKind !== 'plain' ? diffKind : undefined}
            data-revealed={revealedLine === lineNo ? 'true' : undefined}
            className={css['codeLine']}
          >
            <span aria-hidden="true" className={cx(primitives['tabular'], css['lineGutter'])}>
              {lineNo}
            </span>
            <span className={wrap ? css['lineTextWrap'] : css['lineText']}>
              {line.length > 0 ? line : ' '}
            </span>
          </div>
        )
      })}
    </section>
  )
}

export interface StageCodeViewerProps {
  readonly resetKey: string
  readonly artifactId: string
  readonly code: string
  readonly path?: string | undefined
  readonly partial?: boolean | undefined
  readonly compact?: boolean | undefined
  readonly wrap: boolean
  readonly onToggleWrap?: (() => void) | undefined
  readonly t: Translate<SwarmLocaleKey>
  readonly renderCode?: ((input: StageCodeRendererInput) => ReactNode | null) | undefined
  readonly reportMetaActions?: boolean | undefined
  readonly onCodeMetaChange?: ((meta: StageCodeMetaActions | null) => void) | undefined
  readonly onFallbackChange?: ((fallback: boolean) => void) | undefined
}

function HostedCodeSlot({
  renderCode,
  code,
  path,
  wrap,
  partial,
  scrollportRef,
  onLoadFailure,
  fallback,
}: {
  readonly renderCode: (input: StageCodeRendererInput) => ReactNode | null
  readonly code: string
  readonly path?: string | undefined
  readonly wrap: boolean
  readonly partial: boolean
  readonly scrollportRef: (el: HTMLElement | null, nav?: StageCodeScrollNavigation) => void
  readonly onLoadFailure: () => void
  readonly fallback: ReactNode
}) {
  const hosted = renderCode({
    code,
    path,
    wrap,
    partial,
    scrollportRef,
    onLoadFailure,
    fallback,
  })
  return hosted === null || hosted === undefined ? fallback : hosted
}

export function StageCodeViewer({
  resetKey,
  artifactId,
  code,
  path,
  partial = false,
  compact = false,
  wrap,
  onToggleWrap,
  t,
  renderCode,
  reportMetaActions = false,
  onCodeMetaChange,
  onFallbackChange,
}: StageCodeViewerProps) {
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const [factoryFallbackMounts, setFactoryFallbackMounts] = useState(0)
  const scrollNavRef = useRef<StageCodeScrollNavigation | undefined>(undefined)
  const codeRef = useRef(code)

  useLayoutEffect(() => {
    codeRef.current = code
  }, [code])

  const diffSummary = useMemo(() => parseUnifiedDiff(code, path), [code, path])
  const handleScrollportRef = useCallback(
    (_el: HTMLElement | null, nav?: StageCodeScrollNavigation) => {
      scrollNavRef.current = nav
    },
    [],
  )
  const handleLoadFailure = useCallback(() => setFailedKey(resetKey), [resetKey])
  const handleFactoryFallbackActive = useCallback((active: boolean) => {
    setFactoryFallbackMounts((count) => Math.max(0, count + (active ? 1 : -1)))
  }, [])
  const getCopyText = useCallback(() => codeRef.current, [])
  const handleRevealLine = useCallback((line: number) => {
    scrollNavRef.current?.revealLine(line)
  }, [])

  const label = path !== undefined && path.length > 0 ? path : t('stage.codeLabel')
  const directFallback = renderCode === undefined || failedKey === resetKey
  const usingFallback = directFallback || factoryFallbackMounts > 0

  useLayoutEffect(() => {
    onFallbackChange?.(usingFallback)
  }, [onFallbackChange, usingFallback])

  useLayoutEffect(() => {
    if (!reportMetaActions || diffSummary !== null || onCodeMetaChange === undefined) {
      return undefined
    }
    onCodeMetaChange({
      artifactId,
      showWrap: true,
      getCopyText: usingFallback ? getCopyText : null,
    })
    return () => onCodeMetaChange(null)
  }, [artifactId, diffSummary, getCopyText, onCodeMetaChange, reportMetaActions, usingFallback])

  return (
    <div className={cx(primitives['col'], primitives['minW0'], css['root'])}>
      {diffSummary !== null ? (
        <StageDiffBar
          resetKey={resetKey}
          diffSummary={diffSummary}
          partial={partial}
          compact={compact}
          wrap={wrap}
          usingFallback={usingFallback}
          getCopyText={getCopyText}
          onRevealLine={handleRevealLine}
          onToggleWrap={onToggleWrap}
          t={t}
        />
      ) : null}
      <div className={cx(primitives['col'], primitives['minW0'], css['viewerHost'])}>
        {directFallback ? (
          <FallbackCodeView
            key={resetKey}
            code={code}
            path={path}
            wrap={wrap}
            label={label}
            scrollportRef={handleScrollportRef}
          />
        ) : (
          <HostedCodeSlot
            renderCode={renderCode}
            code={code}
            path={path}
            wrap={wrap}
            partial={partial}
            scrollportRef={handleScrollportRef}
            onLoadFailure={handleLoadFailure}
            fallback={
              <FallbackCodeView
                key={resetKey}
                code={code}
                path={path}
                wrap={wrap}
                label={label}
                scrollportRef={handleScrollportRef}
                onActiveChange={handleFactoryFallbackActive}
              />
            }
          />
        )}
      </div>
    </div>
  )
}
