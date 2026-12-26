import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useDeferredValue, useMemo, useState } from 'react'
import type { StageArtifactView } from '@shared'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import css from './StageCsvTable.module.css'
import docCss from './StageDocumentViewer.module.css'
import { StageCopyButton } from '@client/features/stage/chrome/StageNotice'
import {
  filterAndSortIndexedTableRows,
  formatTableAsTsv,
  type DelimitedTablePreview,
  type TableSortDirection,
} from '@client/features/stage/artifact-parser'

interface CsvViewState {
  readonly artifactId: string
  readonly query: string
  readonly sortCol: number | null
  readonly sortDir: TableSortDirection
}

function emptyCsvViewState(artifactId: string): CsvViewState {
  return { artifactId, query: '', sortCol: null, sortDir: 'asc' }
}

export interface StageCsvTableProps {
  readonly artifact: StageArtifactView
  readonly table: DelimitedTablePreview
  readonly textTruncated: boolean
  readonly t: Translate<SwarmLocaleKey>
}

export function StageCsvTable({ artifact, table, textTruncated, t }: StageCsvTableProps) {
  const [viewState, setViewState] = useState<CsvViewState>(() => emptyCsvViewState(artifact.id))
  const activeState =
    viewState.artifactId === artifact.id ? viewState : emptyCsvViewState(artifact.id)
  const deferredQuery = useDeferredValue(activeState.query)

  const visibleRows = useMemo(
    () =>
      filterAndSortIndexedTableRows(
        table.rows,
        deferredQuery,
        activeState.sortCol,
        activeState.sortDir,
      ),
    [activeState.sortCol, activeState.sortDir, deferredQuery, table.rows],
  )

  const handleSortClick = (colIndex: number): void => {
    setViewState((prev) => {
      const current = prev.artifactId === artifact.id ? prev : emptyCsvViewState(artifact.id)
      if (current.sortCol !== colIndex) {
        return { ...current, sortCol: colIndex, sortDir: 'asc' }
      }
      if (current.sortDir === 'asc') {
        return { ...current, sortDir: 'desc' }
      }
      return { ...current, sortCol: null, sortDir: 'asc' }
    })
  }

  const isFiltered = deferredQuery.trim().length > 0
  const baseSummary = isFiltered
    ? t('stage.filteredRowsSummary')
        .replace('{shown}', String(visibleRows.length))
        .replace('{total}', String(table.rows.length))
    : t('stage.rowsSummary')
        .replace('{shown}', String(table.rows.length))
        .replace('{total}', String(table.totalRows))

  return (
    <div className={cx(primitives['col'], docCss['docScroll'])}>
      <div className={css['toolbar']}>
        <input
          type="search"
          aria-label={t('stage.filterRows')}
          placeholder={t('stage.filterRows')}
          value={activeState.query}
          className={cx(primitives['focusRing'], css['filterInput'])}
          onChange={(event) => {
            const query = event.currentTarget.value
            setViewState((prev) => {
              const current =
                prev.artifactId === artifact.id ? prev : emptyCsvViewState(artifact.id)
              return { ...current, query }
            })
          }}
        />
        <output className={cx(primitives['tabular'], css['summary'])}>
          {textTruncated || table.truncated
            ? `${baseSummary} · ${t('stage.truncatedNotice')}`
            : baseSummary}
        </output>
        <StageCopyButton
          idleKey="stage.copyTable"
          getText={() =>
            formatTableAsTsv(
              table.headers,
              visibleRows.map((item) => item.row),
            )
          }
          t={t}
          className={cx(primitives['focusRing'], css['copyBtn'])}
        />
      </div>
      <div className={css['tableWrap']}>
        <table className={css['dataTable']} aria-label={artifact.target}>
          <thead>
            <tr>
              {table.headers.map((header, idx) => {
                const isSorted = activeState.sortCol === idx
                const ariaSort = isSorted
                  ? activeState.sortDir === 'asc'
                    ? 'ascending'
                    : 'descending'
                  : 'none'
                const glyph = !isSorted ? '↕' : activeState.sortDir === 'asc' ? '▲' : '▼'
                return (
                  <th key={`${String(idx)}-${header}`} scope="col" aria-sort={ariaSort}>
                    <button
                      type="button"
                      data-sorted={isSorted ? 'true' : 'false'}
                      aria-label={t('stage.sortColumn').replace('{column}', header)}
                      className={cx(primitives['focusRingInset'], css['sortBtn'])}
                      onClick={() => handleSortClick(idx)}
                    >
                      <span>{header}</span>
                      <span className={css['sortGlyph']} aria-hidden="true">
                        {glyph}
                      </span>
                    </button>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((item) => (
              <tr key={item.originalIndex}>
                {item.row.map((cell, cIdx) => (
                  <td key={`${String(item.originalIndex)}-${String(cIdx)}`}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
