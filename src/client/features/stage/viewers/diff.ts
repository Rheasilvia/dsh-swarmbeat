export interface UnifiedDiffFileSummary {
  readonly path: string
  readonly dir: string
  readonly name: string
  readonly status: 'modified' | 'added' | 'deleted'
  readonly line: number
  readonly additions: number
  readonly deletions: number
  readonly firstHunkIndex: number
  readonly hunkCount: number
}

export interface UnifiedDiffHunkSummary {
  readonly line: number
  readonly header: string
  readonly label: string
  readonly fileIndex: number
  readonly fileName: string
}

export interface UnifiedDiffSummary {
  readonly additions: number
  readonly deletions: number
  readonly files: readonly UnifiedDiffFileSummary[]
  readonly hunks: readonly UnifiedDiffHunkSummary[]
}

export type DiffLineKind = 'add' | 'del' | 'hunk' | 'meta' | 'plain'

export function isUnifiedDiffPath(path: string | undefined): boolean {
  if (path === undefined) return false
  const lower = path.toLowerCase()
  return lower.endsWith('.diff') || lower.endsWith('.patch')
}

export function classifyDiffLine(line: string, isDiff: boolean): DiffLineKind {
  if (!isDiff) return 'plain'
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
  return 'plain'
}

function splitDiffPath(rawPath: string): {
  readonly path: string
  readonly dir: string
  readonly name: string
} {
  const clean =
    rawPath
      .split('\t')[0]
      ?.replace(/^(?:a|b)\//u, '')
      .trim() ?? ''
  const slash = clean.lastIndexOf('/')
  return slash < 0
    ? { path: clean, dir: '', name: clean }
    : { path: clean, dir: clean.slice(0, slash + 1), name: clean.slice(slash + 1) }
}

export function parseUnifiedDiff(
  content: string,
  path: string | undefined,
): UnifiedDiffSummary | null {
  if (!isUnifiedDiffPath(path)) return null
  const lines = content.split('\n')
  let additions = 0
  let deletions = 0
  const hunks: UnifiedDiffHunkSummary[] = []
  const files: Array<{
    path: string
    dir: string
    name: string
    status: 'modified' | 'added' | 'deleted'
    line: number
    additions: number
    deletions: number
    firstHunkIndex: number
    hunkCount: number
  }> = []
  let lastHasGitHeader = false
  let pendingMinusPath: string | null = null
  let pendingMinusLine = 1

  const pushFile = (
    lineNo: number,
    rawPath: string,
    hasGitHeader: boolean,
    status: 'modified' | 'added' | 'deleted' = 'modified',
  ): void => {
    lastHasGitHeader = hasGitHeader
    files.push({
      ...splitDiffPath(rawPath),
      status,
      line: lineNo,
      additions: 0,
      deletions: 0,
      firstHunkIndex: -1,
      hunkCount: 0,
    })
  }

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx] ?? ''
    const lineNo = idx + 1
    if (line.startsWith('diff --git ')) {
      const match = /^diff --git a\/(.+?)\s+b\/(.+)$/u.exec(line)
      pushFile(lineNo, match !== null ? match[2]! : line.slice(11), true)
      pendingMinusPath = null
      continue
    }
    const current = files[files.length - 1]
    if (line.startsWith('new file mode ') && current !== undefined) {
      current.status = 'added'
      continue
    }
    if (line.startsWith('deleted file mode ') && current !== undefined) {
      current.status = 'deleted'
      continue
    }
    if (line.startsWith('--- ')) {
      const minusPath = line.slice(4).trim()
      if (minusPath === '/dev/null' && current !== undefined && lastHasGitHeader) {
        current.status = 'added'
      } else if (current === undefined || !lastHasGitHeader) {
        pendingMinusPath = minusPath
        pendingMinusLine = lineNo
      }
      continue
    }
    if (line.startsWith('+++ ')) {
      const plusPath = line.slice(4).trim()
      if (current !== undefined && lastHasGitHeader) {
        if (plusPath === '/dev/null') current.status = 'deleted'
      } else if (plusPath === '/dev/null' && pendingMinusPath !== null) {
        pushFile(pendingMinusLine, pendingMinusPath, false, 'deleted')
      } else if (plusPath !== '/dev/null') {
        pushFile(
          pendingMinusPath !== null ? pendingMinusLine : lineNo,
          plusPath,
          false,
          pendingMinusPath === '/dev/null' ? 'added' : 'modified',
        )
      }
      pendingMinusPath = null
      continue
    }
    if (line.startsWith('@@')) {
      const match = /^@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/u.exec(line)
      const label = match !== null ? `L${match[1]!}` : `H${String(hunks.length + 1)}`
      const fileIndex = Math.max(0, files.length - 1)
      const activeFile = files[fileIndex]
      if (activeFile !== undefined) {
        if (activeFile.firstHunkIndex < 0) activeFile.firstHunkIndex = hunks.length
        activeFile.hunkCount += 1
      }
      hunks.push({ line: lineNo, header: line, label, fileIndex, fileName: activeFile?.name ?? '' })
    } else if (line.startsWith('+')) {
      additions += 1
      if (current !== undefined) current.additions += 1
    } else if (line.startsWith('-')) {
      deletions += 1
      if (current !== undefined) current.deletions += 1
    }
  }

  return { additions, deletions, files, hunks }
}
