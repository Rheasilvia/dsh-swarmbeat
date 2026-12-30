export interface UnifiedDiffFileSummary {
  readonly path: string
  readonly dir: string
  readonly name: string
  readonly status: 'modified' | 'added' | 'deleted'
  readonly line: number
  readonly additions: number
  readonly deletions: number
  readonly firstHunkIndex: number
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

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/u

export function isUnifiedDiffPath(path: string | undefined): boolean {
  if (path === undefined) return false
  const lower = path.toLowerCase()
  return lower.endsWith('.diff') || lower.endsWith('.patch')
}

function unquoteGitPath(rawPath: string): string {
  const trimmed = (rawPath.split('\t')[0] ?? '').trim()
  if (trimmed.length < 2 || !trimmed.startsWith('"') || !trimmed.endsWith('"')) {
    return trimmed
  }
  const inner = trimmed.slice(1, -1)
  let out = ''
  const bytes: number[] = []
  const flushBytes = (): void => {
    if (bytes.length === 0) return
    out +=
      typeof TextDecoder === 'function'
        ? new TextDecoder().decode(new Uint8Array(bytes))
        : String.fromCharCode(...bytes)
    bytes.length = 0
  }
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]
    if (ch !== '\\' || i + 1 >= inner.length) {
      flushBytes()
      out += ch ?? ''
      continue
    }
    const next = inner[i + 1]!
    if (next >= '0' && next <= '7') {
      const oct = inner.slice(i + 1, i + 4)
      if (/^[0-7]{3}$/u.test(oct)) {
        bytes.push(Number.parseInt(oct, 8))
        i += 3
        continue
      }
    }
    flushBytes()
    i += 1
    if (next === 'n') out += '\n'
    else if (next === 'r') out += '\r'
    else if (next === 't') out += '\t'
    else out += next
  }
  flushBytes()
  return out
}

function parseDiffGitRightPath(line: string): string {
  const rest = line.slice('diff --git '.length).trim()
  if (rest.startsWith('"')) {
    let i = 1
    while (i < rest.length) {
      if (rest[i] === '\\') {
        i += 2
        continue
      }
      if (rest[i] === '"') {
        i += 1
        break
      }
      i += 1
    }
    return rest.slice(i).trim()
  }
  const quotedRight = /\s+("b\/.+")$/u.exec(rest)
  if (quotedRight !== null) return quotedRight[1]!
  const plainMatch = /^a\/(.+?)\s+b\/(.+)$/u.exec(rest)
  return plainMatch !== null ? `b/${plainMatch[2]!}` : rest
}

function splitDiffPath(rawPath: string): {
  readonly path: string
  readonly dir: string
  readonly name: string
} {
  const unquoted = unquoteGitPath(rawPath)
  const clean = unquoted === '/dev/null' ? unquoted : unquoted.replace(/^(?:a|b)\//u, '')
  const slash = clean.lastIndexOf('/')
  return slash < 0
    ? { path: clean, dir: '', name: clean }
    : { path: clean, dir: clean.slice(0, slash + 1), name: clean.slice(slash + 1) }
}

function parseHunkCounts(line: string): {
  readonly oldCount: number
  readonly newCount: number
  readonly newStart: string | null
} | null {
  const match = HUNK_HEADER_RE.exec(line)
  if (match === null) return null
  return {
    oldCount: match[2] !== undefined ? Number(match[2]) : 1,
    newCount: match[4] !== undefined ? Number(match[4]) : 1,
    newStart: match[3] ?? null,
  }
}

export function classifyDiffLines(
  lines: readonly string[],
  isDiff: boolean,
): readonly DiffLineKind[] {
  if (!isDiff) return lines.map(() => 'plain')
  const kinds: DiffLineKind[] = []
  let oldRemaining = 0
  let newRemaining = 0
  for (const line of lines) {
    if (oldRemaining > 0 || newRemaining > 0) {
      if (line.startsWith('+') && newRemaining > 0) {
        newRemaining -= 1
        kinds.push('add')
        continue
      }
      if (line.startsWith('-') && oldRemaining > 0) {
        oldRemaining -= 1
        kinds.push('del')
        continue
      }
      if (line.startsWith(' ') || line === '') {
        oldRemaining = Math.max(0, oldRemaining - 1)
        newRemaining = Math.max(0, newRemaining - 1)
        kinds.push('plain')
        continue
      }
      if (line.startsWith('\\')) {
        kinds.push('plain')
        continue
      }
      oldRemaining = 0
      newRemaining = 0
    }
    const hunk = parseHunkCounts(line)
    if (hunk !== null || line.startsWith('@@')) {
      oldRemaining = hunk?.oldCount ?? 0
      newRemaining = hunk?.newCount ?? 0
      kinds.push('hunk')
    } else if (
      line.startsWith('+++') ||
      line.startsWith('---') ||
      line.startsWith('diff ') ||
      line.startsWith('index ')
    ) {
      kinds.push('meta')
    } else if (line.startsWith('+')) {
      kinds.push('add')
    } else if (line.startsWith('-')) {
      kinds.push('del')
    } else {
      kinds.push('plain')
    }
  }
  return kinds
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
  }> = []
  let lastHasGitHeader = false
  let pendingMinusPath: string | null = null
  let pendingMinusLine = 1
  let oldRemaining = 0
  let newRemaining = 0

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
    })
  }

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx] ?? ''
    const lineNo = idx + 1
    const current = files[files.length - 1]
    if (oldRemaining > 0 || newRemaining > 0) {
      if (line.startsWith('+') && newRemaining > 0) {
        newRemaining -= 1
        additions += 1
        if (current !== undefined) current.additions += 1
        continue
      }
      if (line.startsWith('-') && oldRemaining > 0) {
        oldRemaining -= 1
        deletions += 1
        if (current !== undefined) current.deletions += 1
        continue
      }
      if (line.startsWith(' ') || line === '') {
        oldRemaining = Math.max(0, oldRemaining - 1)
        newRemaining = Math.max(0, newRemaining - 1)
        continue
      }
      if (line.startsWith('\\')) {
        continue
      }
      oldRemaining = 0
      newRemaining = 0
    }
    if (line.startsWith('diff --git ')) {
      pushFile(lineNo, parseDiffGitRightPath(line), true)
      pendingMinusPath = null
      continue
    }
    if (line.startsWith('new file mode ') && current !== undefined) {
      current.status = 'added'
      continue
    }
    if (line.startsWith('deleted file mode ') && current !== undefined) {
      current.status = 'deleted'
      continue
    }
    if (line.startsWith('--- ')) {
      const minusPath = unquoteGitPath(line.slice(4))
      if (minusPath === '/dev/null' && current !== undefined && lastHasGitHeader) {
        current.status = 'added'
      } else if (current === undefined || !lastHasGitHeader) {
        pendingMinusPath = minusPath
        pendingMinusLine = lineNo
      }
      continue
    }
    if (line.startsWith('+++ ')) {
      const plusPath = unquoteGitPath(line.slice(4))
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
      const hunk = parseHunkCounts(line)
      oldRemaining = hunk?.oldCount ?? 0
      newRemaining = hunk?.newCount ?? 0
      const label =
        hunk?.newStart !== null && hunk !== null
          ? `L${hunk.newStart}`
          : `H${String(hunks.length + 1)}`
      const fileIndex = Math.max(0, files.length - 1)
      const activeFile = files[fileIndex]
      if (activeFile !== undefined && activeFile.firstHunkIndex < 0) {
        activeFile.firstHunkIndex = hunks.length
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
