import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { StageCodeRendererInput, StageDocumentRenderers, SwarmLocaleKey } from '@client/ui'
import css from './PlaygroundCodeViewer.module.css'

function languageForPath(path: string | undefined): string {
  const lower = (path ?? '').toLowerCase()
  if (lower.endsWith('.diff') || lower.endsWith('.patch')) return 'Diff'
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return 'TypeScript'
  if (lower.endsWith('.json')) return 'JSON'
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'Markdown'
  return 'Plain Text'
}

function diffLineKind(line: string, isDiff: boolean): string | undefined {
  if (!isDiff) return undefined
  if (line.startsWith('@@')) return 'hunk'
  if (
    line.startsWith('+++') ||
    line.startsWith('---') ||
    line.startsWith('diff ') ||
    line.startsWith('index ')
  ) {
    return 'meta'
  }
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  return undefined
}

function PlaygroundCodeViewer({
  code,
  path,
  wrap = false,
  scrollportRef,
  t,
}: StageCodeRendererInput & { readonly t: Translate<SwarmLocaleKey> }) {
  const scrollerRef = useRef<HTMLElement | null>(null)
  const [revealedLine, setRevealedLine] = useState<number | null>(null)
  const [copied, setCopied] = useState(false)
  const language = languageForPath(path)
  const isDiff = language === 'Diff'
  const lines = useMemo(() => code.split('\n'), [code])

  const revealLine = useCallback((lineNo: number) => {
    setRevealedLine(lineNo)
    const scroller = scrollerRef.current
    if (scroller === null) return
    const row = scroller.querySelector(`[data-line="${String(lineNo)}"]`)
    if (row instanceof HTMLElement && typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'center' })
    }
  }, [])

  const restoreScroll = useCallback((top: number) => {
    if (scrollerRef.current !== null) scrollerRef.current.scrollTop = top
  }, [])

  useEffect(() => {
    if (scrollportRef === undefined) return undefined
    scrollportRef(scrollerRef.current, { revealLine, restoreScroll })
    return () => scrollportRef(null)
  }, [restoreScroll, revealLine, scrollportRef])

  const handleCopy = (): void => {
    void navigator.clipboard
      ?.writeText(code)
      .then(() => setCopied(true))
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
          return (
            <div
              key={lineNo}
              data-line={lineNo}
              data-diff={diffLineKind(line, isDiff)}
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
