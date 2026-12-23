import { readBoundedStreamBytes } from './stage-sandbox-templates.ts'

export const MAX_STAGE_TEXT_PREVIEW_BYTES = 512 * 1024
export const MAX_CSV_PREVIEW_ROWS = 200

export interface DelimitedTablePreview {
  readonly headers: readonly string[]
  readonly rows: readonly (readonly string[])[]
  readonly totalRows: number
  readonly truncated: boolean
}

export interface IndexedTableRow {
  readonly row: readonly string[]
  readonly originalIndex: number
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

function parseContentRangeTotalBytes(contentRange: string | null): number | null {
  if (contentRange === null) return null
  const match = /^bytes\s+(?:\*|\d+-\d+)\/(\d+)$/iu.exec(contentRange.trim())
  if (match === null) return null
  const total = Number(match[1])
  return Number.isFinite(total) ? total : null
}

function trimTruncatedTrailingLine(text: string): string {
  const lastNewline = text.lastIndexOf('\n')
  return lastNewline > text.length * 0.6 ? text.slice(0, lastNewline) : text
}

export async function readBoundedTextPreview(
  resp: Response,
  maxBytes = MAX_STAGE_TEXT_PREVIEW_BYTES,
): Promise<{ readonly text: string; readonly truncated: boolean }> {
  const totalBytes = parseContentRangeTotalBytes(resp.headers.get('content-range'))
  const headerTruncated = totalBytes !== null && totalBytes > maxBytes

  if (resp.body !== null && typeof resp.body.getReader === 'function') {
    const { bytes, capped } = await readBoundedStreamBytes(resp.body, maxBytes, true)
    const decoded = new TextDecoder().decode(bytes)
    const truncated = headerTruncated || capped || decoded.length > maxBytes
    if (decoded.length > maxBytes) {
      return { text: truncateStageTextPreview(decoded).text, truncated: true }
    }
    return {
      text: truncated ? trimTruncatedTrailingLine(decoded) : decoded,
      truncated,
    }
  }

  const raw = await resp.text()
  const preview = truncateStageTextPreview(raw)
  const truncated = headerTruncated || preview.truncated
  return {
    text: truncated && !preview.truncated ? trimTruncatedTrailingLine(preview.text) : preview.text,
    truncated,
  }
}

function parseDelimitedRows(source: string, delimiter: ',' | '\t'): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false
  let hasContent = false
  const len = source.length
  const pushRow = (): void => {
    row.push(cell)
    cell = ''
    if (hasContent || row.some((entry) => entry.trim().length > 0)) {
      rows.push(row)
    }
    row = []
    hasContent = false
  }
  for (let i = 0; i < len; i += 1) {
    const ch = source[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          cell += '"'
          hasContent = true
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
        if (ch.trim().length > 0) hasContent = true
      }
      continue
    }
    if (ch === '"' && cell.length === 0) {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(cell)
      cell = ''
    } else if (ch === '\r') {
      if (source[i + 1] === '\n') i += 1
      pushRow()
    } else if (ch === '\n') {
      pushRow()
    } else {
      cell += ch
      if (ch.trim().length > 0) hasContent = true
    }
  }
  if (cell.length > 0 || row.length > 0) pushRow()
  return rows
}

export function parseDelimitedTable(
  text: string,
  delimiter: ',' | '\t',
  maxRows = MAX_CSV_PREVIEW_ROWS,
): DelimitedTablePreview {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const records = parseDelimitedRows(source, delimiter)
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

function compareNonEmptyTableCells(a: string, b: string): number {
  if (NUMERIC_CELL_PATTERN.test(a) && NUMERIC_CELL_PATTERN.test(b)) {
    return Number(a) - Number(b)
  }
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
}

export function filterAndSortIndexedTableRows(
  rows: readonly (readonly string[])[],
  query: string,
  sortCol: number | null,
  sortDir: TableSortDirection,
): readonly IndexedTableRow[] {
  const needle = query.trim().toLowerCase()
  const indexed: IndexedTableRow[] = []
  for (let originalIndex = 0; originalIndex < rows.length; originalIndex += 1) {
    const row = rows[originalIndex]
    if (row === undefined) continue
    if (needle.length === 0 || row.some((cell) => cell.toLowerCase().includes(needle))) {
      indexed.push({ row, originalIndex })
    }
  }
  if (sortCol === null) {
    return indexed
  }
  return indexed.sort((leftItem, rightItem) => {
    const a = (leftItem.row[sortCol] ?? '').trim()
    const b = (rightItem.row[sortCol] ?? '').trim()
    const aEmpty = a.length === 0
    const bEmpty = b.length === 0
    if (aEmpty !== bEmpty) {
      return aEmpty ? 1 : -1
    }
    if (!aEmpty) {
      const cmp = compareNonEmptyTableCells(a, b)
      if (cmp !== 0) {
        return sortDir === 'asc' ? cmp : -cmp
      }
    }
    return leftItem.originalIndex - rightItem.originalIndex
  })
}

export function filterAndSortTableRows(
  rows: readonly (readonly string[])[],
  query: string,
  sortCol: number | null,
  sortDir: TableSortDirection,
): readonly (readonly string[])[] {
  return filterAndSortIndexedTableRows(rows, query, sortCol, sortDir).map((item) => item.row)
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
