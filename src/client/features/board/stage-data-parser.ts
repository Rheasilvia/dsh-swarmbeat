import Papa from 'papaparse'

export const MAX_STAGE_TEXT_PREVIEW_BYTES = 512 * 1024
export const MAX_CSV_PREVIEW_ROWS = 200

export interface DelimitedTablePreview {
  readonly headers: readonly string[]
  readonly rows: readonly (readonly string[])[]
  readonly totalRows: number
  readonly truncated: boolean
}

export type JsonPreviewParseResult =
  | {
      readonly ok: true
      readonly value: unknown
      readonly isTreeData: boolean
    }
  | { readonly ok: false }

export function truncateStageTextPreview(raw: string): {
  readonly text: string
  readonly truncated: boolean
} {
  if (raw.length <= MAX_STAGE_TEXT_PREVIEW_BYTES) {
    return { text: raw, truncated: false }
  }
  const sliced = raw.slice(0, MAX_STAGE_TEXT_PREVIEW_BYTES)
  const lastNewline = sliced.lastIndexOf('\n')
  const cut =
    lastNewline > MAX_STAGE_TEXT_PREVIEW_BYTES * 0.6 ? sliced.slice(0, lastNewline) : sliced
  return { text: cut, truncated: true }
}

export function parseDelimitedTable(
  text: string,
  delimiter: ',' | '\t',
  maxRows = MAX_CSV_PREVIEW_ROWS,
): DelimitedTablePreview {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const parsed = Papa.parse<string[]>(source, {
    delimiter,
    skipEmptyLines: 'greedy',
    download: false,
    worker: false,
  })
  const records = parsed.data
  const header = records[0]
  if (header === undefined) {
    return { headers: [], rows: [], totalRows: 0, truncated: false }
  }
  const dataRecords = records.slice(1)
  const visibleRows = dataRecords.slice(0, Math.max(0, maxRows))
  const colCount = visibleRows.reduce((max, row) => Math.max(max, row.length), header.length)
  const normalizeRow = (row: readonly string[]): readonly string[] =>
    row.length >= colCount ? row : [...row, ...Array<string>(colCount - row.length).fill('')]

  return {
    headers: normalizeRow(header),
    rows: visibleRows.map(normalizeRow),
    totalRows: dataRecords.length,
    truncated: dataRecords.length > visibleRows.length,
  }
}

export type TableSortDirection = 'asc' | 'desc'

const NUMERIC_CELL_PATTERN = /^-?\d+(?:\.\d+)?$/u

function compareTableCells(left: string, right: string): number {
  const a = left.trim()
  const b = right.trim()
  if (a.length === 0 && b.length === 0) return 0
  if (a.length === 0) return 1
  if (b.length === 0) return -1
  if (NUMERIC_CELL_PATTERN.test(a) && NUMERIC_CELL_PATTERN.test(b)) {
    return Number(a) - Number(b)
  }
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
}

export function filterAndSortTableRows(
  rows: readonly (readonly string[])[],
  query: string,
  sortCol: number | null,
  sortDir: TableSortDirection,
): readonly (readonly string[])[] {
  const needle = query.trim().toLowerCase()
  const filtered =
    needle.length === 0
      ? rows
      : rows.filter((row) => row.some((cell) => cell.toLowerCase().includes(needle)))
  if (sortCol === null) {
    return filtered
  }
  return filtered
    .map((row, index) => ({ row, index }))
    .sort((leftItem, rightItem) => {
      const a = leftItem.row[sortCol] ?? ''
      const b = rightItem.row[sortCol] ?? ''
      const cmp = compareTableCells(a, b)
      if (cmp !== 0) {
        return sortDir === 'asc' ? cmp : -cmp
      }
      return leftItem.index - rightItem.index
    })
    .map((item) => item.row)
}

export function formatTableAsTsv(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const sanitizeCell = (cell: string): string => cell.replace(/[\t\r\n]+/gu, ' ')
  return [headers, ...rows].map((row) => row.map(sanitizeCell).join('\t')).join('\n')
}

export function tryParseJsonObject(text: string): JsonPreviewParseResult {
  if (text.length > MAX_STAGE_TEXT_PREVIEW_BYTES) {
    return { ok: false }
  }
  try {
    const value: unknown = JSON.parse(text)
    return {
      ok: true,
      value,
      isTreeData: typeof value === 'object' && value !== null,
    }
  } catch {
    return { ok: false }
  }
}
