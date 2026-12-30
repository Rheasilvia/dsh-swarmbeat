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
      if (event.defaultPrevented || event.key !== 'Escape' || event.isComposing) return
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
  const safeFileIdx = diffSummary.files.length > 0 ? activeFileIndex % diffSummary.files.length : 0
  const activeFile = diffSummary.files[safeFileIdx]
  const activeFileHasHunk =
    activeFile !== undefined &&
    activeHunk !== undefined &&
    activeFile.firstHunkIndex >= 0 &&
    activeHunk.fileIndex === safeFileIdx
  const isMultiFile = diffSummary.files.length > 1
  const badgeText = activeFileHasHunk
    ? isMultiFile
      ? compact
        ? `${activeHunk.fileName} (${String(safeHunkIdx + 1)}/${String(hunkCount)})`
        : `${activeHunk.fileName} · @@ ${activeHunk.label} (${String(safeHunkIdx + 1)}/${String(hunkCount)})`
      : `@@ ${activeHunk.label} (${String(safeHunkIdx + 1)}/${String(hunkCount)})`
    : activeFile !== undefined
      ? activeFile.name
      : activeHunk !== undefined
        ? `@@ ${activeHunk.label} (${String(safeHunkIdx + 1)}/${String(hunkCount)})`
        : null
  const badgeTitle = activeFileHasHunk
    ? `${activeFile.path} · ${activeHunk.header}`
    : activeFile !== undefined
      ? activeFile.path
      : activeHunk?.header

  const jumpHunk = (delta: -1 | 1): void => {
    if (hunkCount === 0) return
    let next: number
    if (activeFileHasHunk || activeFile === undefined) {
      next = (safeHunkIdx + delta + hunkCount) % hunkCount
    } else if (delta === 1) {
      const after = diffSummary.hunks.findIndex((h) => h.line > activeFile.line)
      next = after >= 0 ? after : 0
    } else {
      let before = -1
      for (let i = hunkCount - 1; i >= 0; i -= 1) {
        if ((diffSummary.hunks[i]?.line ?? 0) < activeFile.line) {
          before = i
          break
        }
      }
      next = before >= 0 ? before : hunkCount - 1
    }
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
  const btnCls = cx(primitives['focusRing'], css['actionBtn'])
  const rowCls = cx(
    primitives['row'],
    primitives['mono'],
    primitives['focusRingInset'],
    css['fileRow'],
  )
  const pathCls = cx(
    primitives['inlineRow'],
    primitives['minW0'],
    primitives['ellipsis'],
    css['filePath'],
  )
  const statsCls = cx(
    primitives['inlineRow'],
    primitives['shrink0'],
    primitives['tabular'],
    css['barGroup'],
  )

  return (
    <div ref={anchorRef} className={cx(primitives['shrink0'], css['diffBarAnchor'])}>
      <div className={cx(primitives['rowWrap'], css['diffBar'])}>
        <div className={cx(primitives['inlineRow'], primitives['minW0'], css['barGroup'])}>
          {isMultiFile ? (
            <button
              ref={toggleBtnRef}
              type="button"
              aria-expanded={fileListOpen}
              aria-controls={popoverId}
              className={cx(btnCls, css['filesToggleBtn'])}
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
          <span className={cx(primitives['inlineRow'], primitives['tabular'], css['barGroup'])}>
            <span className={css['addCount']}>
              {`${partial ? '~' : ''}+${String(diffSummary.additions)}`}
            </span>
            <span className={css['delCount']}>{`-${String(diffSummary.deletions)}`}</span>
            {!compact && totalChanged > 0 ? (
              <span data-diff-ratio="true" className={css['ratioBar']} aria-hidden="true">
                <span className={css['ratioAdd']} style={{ width: `${String(addPct)}%` }} />
                <span className={css['ratioDel']} style={{ width: `${String(100 - addPct)}%` }} />
              </span>
            ) : null}
          </span>
          {badgeText !== null ? (
            <span
              className={cx(primitives['mono'], primitives['ellipsis'], css['hunkBadge'])}
              title={badgeTitle}
            >
              {badgeText}
            </span>
          ) : null}
        </div>
        <div className={cx(primitives['inlineRow'], primitives['shrink0'], css['barGroup'])}>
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
          data-compact={compact ? 'true' : undefined}
          className={cx(
            primitives['col'],
            css['filePopover'],
            compact ? css['filePopoverCompact'] : undefined,
          )}
        >
          {diffSummary.files.length >= 6 ? (
            <input
              type="search"
              aria-label={filterLabel}
              placeholder={filterLabel}
              value={fileQuery}
              className={cx(primitives['mono'], primitives['focusRingInset'], css['filterInput'])}
              onChange={(event) =>
                setPopover({ key: resetKey, open: true, query: event.target.value })
              }
            />
          ) : null}
          <div className={cx(primitives['col'], css['fileList'])}>
            {filteredFiles.length === 0 ? (
              <output className={css['emptyFilter']}>{t('stage.diffFilterEmpty')}</output>
            ) : (
              filteredFiles.map(({ file, index }) => (
                <button
                  key={`${file.path}:${String(file.line)}`}
                  type="button"
                  data-active={index === safeFileIdx ? 'true' : undefined}
                  title={file.path}
                  className={rowCls}
                  onClick={() => jumpToFile(index)}
                >
                  <span className={pathCls}>
                    <span
                      data-status={file.status}
                      className={cx(primitives['shrink0'], css['statusBadge'])}
                    >
                      {file.status === 'added' ? 'A' : file.status === 'deleted' ? 'D' : 'M'}
                    </span>
                    {!compact && file.dir.length > 0 ? (
                      <span className={cx(primitives['ellipsis'], css['fileDir'])}>{file.dir}</span>
                    ) : null}
                    <span className={css['fileName']}>{file.name}</span>
                  </span>
                  <span className={statsCls}>
                    <span className={css['addCount']}>{`+${String(file.additions)}`}</span>
                    <span className={css['delCount']}>{`-${String(file.deletions)}`}</span>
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
