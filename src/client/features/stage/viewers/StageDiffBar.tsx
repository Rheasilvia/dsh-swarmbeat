import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { cx } from '@client/components/cx'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { StageCopyButton } from '@client/features/stage/chrome/StageNotice'
import css from './StageCodeViewer.module.css'
import type { UnifiedDiffSummary } from './diff.ts'

export interface StageDiffBarProps {
  readonly resetKey: string
  readonly diffSummary: UnifiedDiffSummary
  readonly partial: boolean
  readonly compact: boolean
  readonly wrap: boolean
  readonly usingFallback: boolean
  readonly getCopyText: () => string
  readonly onRevealLine: (line: number) => void
  readonly onToggleWrap?: (() => void) | undefined
  readonly t: Translate<SwarmLocaleKey>
}

export function StageDiffBar({
  resetKey,
  diffSummary,
  partial,
  compact,
  wrap,
  usingFallback,
  getCopyText,
  onRevealLine,
  onToggleWrap,
  t,
}: StageDiffBarProps) {
  const popoverId = useId()
  const [cursor, setCursor] = useState({ key: resetKey, hunk: 0, file: 0 })
  const [popover, setPopover] = useState({ key: resetKey, open: false, query: '' })
  const anchorRef = useRef<HTMLDivElement | null>(null)
  const toggleBtnRef = useRef<HTMLButtonElement | null>(null)

  const hunkIndex = cursor.key === resetKey ? cursor.hunk : 0
  const activeFileIndex = cursor.key === resetKey ? cursor.file : 0
  const fileListOpen = popover.key === resetKey && popover.open
  const fileQuery = popover.key === resetKey ? popover.query : ''

  useEffect(() => {
    if (!fileListOpen) return undefined
    const onOutside = (event: Event): void => {
      if (anchorRef.current !== null && !anchorRef.current.contains(event.target as Node)) {
        setPopover((prev) => ({ ...prev, open: false }))
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      setPopover((prev) => ({ ...prev, open: false }))
      toggleBtnRef.current?.focus()
    }
    window.addEventListener('pointerdown', onOutside, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onOutside, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [fileListOpen])

  const totalChanged = diffSummary.additions + diffSummary.deletions
  const addPct = totalChanged > 0 ? Math.round((diffSummary.additions / totalChanged) * 100) : 50
  const hunkCount = diffSummary.hunks.length
  const safeHunkIdx = hunkCount > 0 ? hunkIndex % hunkCount : 0
  const activeHunk = hunkCount > 0 ? diffSummary.hunks[safeHunkIdx] : undefined
  const activeFile =
    diffSummary.files.length > 0
      ? (diffSummary.files[activeFileIndex % diffSummary.files.length] ?? diffSummary.files[0])
      : undefined
  const isMultiFile = diffSummary.files.length > 1
  const hunkLabel =
    activeHunk !== undefined
      ? isMultiFile
        ? compact
          ? `${activeHunk.fileName} (${String(safeHunkIdx + 1)}/${String(hunkCount)})`
          : `${activeHunk.fileName} · @@ ${activeHunk.label} (${String(safeHunkIdx + 1)}/${String(hunkCount)})`
        : `@@ ${activeHunk.label} (${String(safeHunkIdx + 1)}/${String(hunkCount)})`
      : null

  const jumpHunk = (delta: -1 | 1): void => {
    if (hunkCount === 0) return
    const next = (safeHunkIdx + delta + hunkCount) % hunkCount
    const target = diffSummary.hunks[next]
    if (target === undefined) return
    setCursor({ key: resetKey, hunk: next, file: target.fileIndex })
    onRevealLine(target.line)
  }

  const jumpToFile = (fileIdx: number): void => {
    const target = diffSummary.files[fileIdx]
    if (target === undefined) return
    setCursor({
      key: resetKey,
      hunk: target.firstHunkIndex >= 0 ? target.firstHunkIndex : safeHunkIdx,
      file: fileIdx,
    })
    onRevealLine(target.line)
    setPopover((prev) => ({ ...prev, open: false }))
    toggleBtnRef.current?.focus()
  }

  const filteredFiles = useMemo(() => {
    if (!fileListOpen) return []
    const needle = fileQuery.trim().toLowerCase()
    return diffSummary.files
      .map((file, index) => ({ file, index }))
      .filter(({ file }) => needle.length === 0 || file.path.toLowerCase().includes(needle))
  }, [diffSummary, fileListOpen, fileQuery])

  const filterLabel = t('stage.diffFilterFiles', { count: diffSummary.files.length })
  const btnCls = cx(primitives['focusRing'], css['btn'])
  const rowCls = cx(
    primitives['row'],
    primitives['mono'],
    primitives['focusRingInset'],
    css['fRow'],
  )
  const pathCls = cx(
    primitives['inlineRow'],
    primitives['minW0'],
    primitives['ellipsis'],
    css['fPath'],
  )
  const statsCls = cx(
    primitives['inlineRow'],
    primitives['shrink0'],
    primitives['tabular'],
    css['grp'],
  )

  return (
    <div ref={anchorRef} className={cx(primitives['shrink0'], css['anchor'])}>
      <div className={cx(primitives['rowWrap'], css['bar'])}>
        <div className={cx(primitives['inlineRow'], primitives['minW0'], css['grp'])}>
          {isMultiFile ? (
            <button
              ref={toggleBtnRef}
              type="button"
              aria-expanded={fileListOpen}
              aria-controls={popoverId}
              className={cx(btnCls, css['fBtn'])}
              onClick={() =>
                setPopover((prev) => ({
                  key: resetKey,
                  open: prev.key === resetKey ? !prev.open : true,
                  query: prev.key === resetKey ? prev.query : '',
                }))
              }
            >
              {`${t('stage.diffFiles', { count: diffSummary.files.length })} ${fileListOpen ? '▴' : '▾'}`}
            </button>
          ) : null}
          <span className={cx(primitives['inlineRow'], primitives['tabular'], css['grp'])}>
            <span className={css['add']}>
              {`${partial ? '~' : ''}+${String(diffSummary.additions)}`}
            </span>
            <span className={css['del']}>{`-${String(diffSummary.deletions)}`}</span>
            {!compact && totalChanged > 0 ? (
              <span data-diff-ratio="true" className={css['rat']} aria-hidden="true">
                <span className={css['ratA']} style={{ width: `${String(addPct)}%` }} />
                <span className={css['ratD']} style={{ width: `${String(100 - addPct)}%` }} />
              </span>
            ) : null}
          </span>
          {hunkLabel !== null && activeHunk !== undefined ? (
            <span
              className={cx(primitives['mono'], primitives['ellipsis'], css['hunk'])}
              title={
                activeFile !== undefined
                  ? `${activeFile.path} · ${activeHunk.header}`
                  : activeHunk.header
              }
            >
              {hunkLabel}
            </span>
          ) : null}
        </div>
        <div className={cx(primitives['inlineRow'], primitives['shrink0'], css['grp'])}>
          {hunkCount > 0 ? (
            <>
              <button
                type="button"
                aria-label={t('stage.diffPrevHunk')}
                title={t('stage.diffPrevHunk')}
                className={btnCls}
                onClick={() => jumpHunk(-1)}
              >
                ▲
              </button>
              <button
                type="button"
                aria-label={t('stage.diffNextHunk')}
                title={t('stage.diffNextHunk')}
                className={btnCls}
                onClick={() => jumpHunk(1)}
              >
                ▼
              </button>
            </>
          ) : null}
          {onToggleWrap !== undefined ? (
            <button
              type="button"
              aria-pressed={wrap}
              title={wrap ? t('stage.codeUnwrap') : t('stage.codeWrap')}
              className={btnCls}
              onClick={onToggleWrap}
            >
              {t('stage.wrap')}
            </button>
          ) : null}
          {usingFallback ? (
            <StageCopyButton
              key={resetKey}
              idleKey="stage.copy"
              getText={getCopyText}
              t={t}
              className={btnCls}
            />
          ) : null}
        </div>
      </div>
      {isMultiFile && fileListOpen ? (
        <section
          id={popoverId}
          aria-label={t('stage.diffFileIndex')}
          className={cx(primitives['col'], css['pop'])}
        >
          {diffSummary.files.length >= 6 ? (
            <input
              type="search"
              aria-label={filterLabel}
              placeholder={filterLabel}
              value={fileQuery}
              className={cx(primitives['mono'], primitives['focusRingInset'], css['flt'])}
              onChange={(event) =>
                setPopover({ key: resetKey, open: true, query: event.target.value })
              }
            />
          ) : null}
          <div className={cx(primitives['col'], css['list'])}>
            {filteredFiles.length === 0 ? (
              <output className={css['empty']}>{t('stage.diffFilterEmpty')}</output>
            ) : (
              filteredFiles.map(({ file, index }) => (
                <button
                  key={`${file.path}:${String(file.line)}`}
                  type="button"
                  data-active={index === activeFileIndex ? 'true' : undefined}
                  title={file.path}
                  className={rowCls}
                  onClick={() => jumpToFile(index)}
                >
                  <span className={pathCls}>
                    <span
                      data-status={file.status}
                      className={cx(primitives['shrink0'], css['st'])}
                    >
                      {file.status === 'added' ? 'A' : file.status === 'deleted' ? 'D' : 'M'}
                    </span>
                    {!compact && file.dir.length > 0 ? (
                      <span className={cx(primitives['ellipsis'], css['dir'])}>{file.dir}</span>
                    ) : null}
                    <span className={css['fName']}>{file.name}</span>
                  </span>
                  <span className={statsCls}>
                    <span className={css['add']}>{`+${String(file.additions)}`}</span>
                    <span className={css['del']}>{`-${String(file.deletions)}`}</span>
                  </span>
                </button>
              ))
            )}
          </div>
        </section>
      ) : null}
    </div>
  )
}
