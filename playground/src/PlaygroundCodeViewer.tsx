import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  classifyDiffLines,
  isUnifiedDiffPath,
  type StageCodeRendererInput,
  type StageDocumentRenderers,
  type SwarmLocaleKey,
} from '@client/ui'
import css from './PlaygroundCodeViewer.module.css'

function languageForPath(path: string | undefined): string {
  if (isUnifiedDiffPath(path)) return 'Diff'
  const lower = (path ?? '').toLowerCase()
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return 'TypeScript'
  if (lower.endsWith('.json')) return 'JSON'
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'Markdown'
  return 'Plain Text'
}

function PlaygroundCodeViewer({
  code,
  path,
  wrap = false,
  scrollportRef,
  t,
}: StageCodeRendererInput & { readonly t: Translate<SwarmLocaleKey> }) {
  const scrollerRef = useRef<HTMLElement | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const contentKey = `${path ?? ''}\0${code}`
  const [revealed, setRevealed] = useState<{ readonly key: string; readonly line: number | null }>({
    key: contentKey,
    line: null,
  })
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const revealedLine = revealed.key === contentKey ? revealed.line : null
  const copied = copiedKey === contentKey
  const language = languageForPath(path)
  const isDiff = isUnifiedDiffPath(path)
  const lines = useMemo(() => code.split('\n'), [code])
  const diffKinds = useMemo(() => classifyDiffLines(lines, isDiff), [isDiff, lines])

  const revealLine = useCallback(
    (lineNo: number) => {
      setRevealed({ key: contentKey, line: lineNo })
      const scroller = scrollerRef.current
      if (scroller === null) return
      const row = scroller.querySelector(`[data-line="${String(lineNo)}"]`)
      if (row instanceof HTMLElement && typeof row.scrollIntoView === 'function') {
        row.scrollIntoView({ block: 'center' })
      }
    },
    [contentKey],
  )

  const restoreScroll = useCallback((top: number) => {
    if (scrollerRef.current !== null) scrollerRef.current.scrollTop = top
  }, [])

  useLayoutEffect(() => {
    if (scrollerRef.current !== null) scrollerRef.current.scrollTop = 0
  }, [contentKey])

  useLayoutEffect(() => {
    if (scrollportRef === undefined) return undefined
    scrollportRef(scrollerRef.current, { revealLine, restoreScroll })
    return () => scrollportRef(null)
  }, [restoreScroll, revealLine, scrollportRef])

  useEffect(
    () => () => {
      clearTimeout(copyTimerRef.current)
    },
    [contentKey],
  )

  const handleCopy = (): void => {
    clearTimeout(copyTimerRef.current)
    void navigator.clipboard
      ?.writeText(code)
      .then(() => {
        setCopiedKey(contentKey)
        copyTimerRef.current = setTimeout(() => {
          setCopiedKey((current) => (current === contentKey ? null : current))
        }, 1200)
      })
      .catch(() => undefined)
  }

  return (
    <div className={css['root']}>
      <div className={css['toolbar']}>
        <span className={css['lang']}>{language}</span>
        <button type="button" className={css['copyBtn']} onClick={handleCopy}>
          {copied ? t('stage.copied') : t('stage.copy')}
        </button>
      </div>
      <section
        ref={scrollerRef}
        aria-label={path ?? t('stage.codeLabel')}
        className={css['scroller']}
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
              className={css['line']}
            >
              <span aria-hidden="true" className={css['gutter']}>
                {lineNo}
              </span>
              <span className={wrap ? css['textWrap'] : css['text']}>
                {line.length > 0 ? line : ' '}
              </span>
            </div>
          )
        })}
      </section>
    </div>
  )
}

export function createPlaygroundDocumentRenderers(
  t: Translate<SwarmLocaleKey>,
): StageDocumentRenderers {
  return {
    renderCode: (input) => <PlaygroundCodeViewer {...input} t={t} />,
  }
}
