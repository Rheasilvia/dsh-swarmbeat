import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { cx } from '@client/components/cx'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import css from './StageCodeViewer.module.css'
import { StageDiffBar } from './StageDiffBar.tsx'
import { classifyDiffLine, isUnifiedDiffPath, parseUnifiedDiff } from './diff.ts'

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
}: {
  readonly code: string
  readonly path?: string | undefined
  readonly wrap: boolean
  readonly label: string
  readonly scrollportRef: (el: HTMLElement | null, nav?: StageCodeScrollNavigation) => void
}) {
  const scrollerRef = useRef<HTMLElement | null>(null)
  const [revealedLine, setRevealedLine] = useState<number | null>(null)
  const isDiff = isUnifiedDiffPath(path)
  const lines = useMemo(() => code.split('\n'), [code])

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

  useEffect(() => {
    scrollportRef(scrollerRef.current, { revealLine, restoreScroll })
    return () => scrollportRef(null)
  }, [restoreScroll, revealLine, scrollportRef])

  return (
    <section
      ref={scrollerRef}
      aria-label={label}
      className={cx(primitives['mono'], primitives['focusRingInset'], css['code'])}
    >
      {lines.map((line, index) => {
        const lineNo = index + 1
        const diffKind = classifyDiffLine(line, isDiff)
        return (
          <div
            key={lineNo}
            data-line={lineNo}
            data-diff={diffKind !== 'plain' ? diffKind : undefined}
            data-revealed={revealedLine === lineNo ? 'true' : undefined}
            className={css['ln']}
          >
            <span aria-hidden="true" className={cx(primitives['tabular'], css['gut'])}>
              {lineNo}
            </span>
            <span className={wrap ? css['txtW'] : css['txt']}>{line.length > 0 ? line : ' '}</span>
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
  const [scrollNav, setScrollNav] = useState<StageCodeScrollNavigation | undefined>(undefined)
  const codeRef = useRef(code)

  useLayoutEffect(() => {
    codeRef.current = code
  }, [code])

  const diffSummary = useMemo(() => parseUnifiedDiff(code, path), [code, path])
  const handleScrollportRef = useCallback(
    (_el: HTMLElement | null, nav?: StageCodeScrollNavigation) => {
      setScrollNav((prev) => (prev === nav ? prev : nav))
    },
    [],
  )
  const handleLoadFailure = useCallback(() => setFailedKey(resetKey), [resetKey])
  const getCopyText = useCallback(() => codeRef.current, [])
  const handleRevealLine = useCallback((line: number) => scrollNav?.revealLine(line), [scrollNav])

  const hostedNode =
    failedKey !== resetKey && renderCode !== undefined
      ? renderCode({
          code,
          path,
          wrap,
          partial,
          scrollportRef: handleScrollportRef,
          onLoadFailure: handleLoadFailure,
        })
      : null
  const usingFallback = hostedNode === null || hostedNode === undefined
  const label = path !== undefined && path.length > 0 ? path : t('stage.codeLabel')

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
    <div className={cx(primitives['col'], primitives['minW0'], css['wrap'])}>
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
      <div className={cx(primitives['col'], primitives['minW0'], css['host'])}>
        {usingFallback ? (
          <FallbackCodeView
            code={code}
            path={path}
            wrap={wrap}
            label={label}
            scrollportRef={handleScrollportRef}
          />
        ) : (
          hostedNode
        )}
      </div>
    </div>
  )
}
