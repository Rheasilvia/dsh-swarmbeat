import { closeSync, createReadStream, existsSync, statSync } from 'node:fs'
import { extname, posix, resolve } from 'node:path'
import { Readable } from 'node:stream'
import type { Board } from '@host/board'
import {
  inspectWorkspaceFile,
  isPathWithin,
  isSamePath,
  openContainedFile,
  type WorkspaceFileOpenResult,
} from '@host/platform'
import { memberWorkspacesOf, normalizeStageRelativePath, type StageArtifactView } from '@shared'

const ASSET_MIME_ENTRIES: ReadonlyArray<readonly [string, string]> = [
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.wasm', 'application/wasm'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.bmp', 'image/bmp'],
  ['.avif', 'image/avif'],
  ['.ico', 'image/x-icon'],
  ['.svg', 'image/svg+xml; charset=utf-8'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
  ['.otf', 'font/otf'],
  ['.eot', 'application/vnd.ms-fontobject'],
  ['.mp3', 'audio/mpeg'],
  ['.wav', 'audio/wav'],
  ['.ogg', 'audio/ogg'],
  ['.flac', 'audio/flac'],
  ['.m4a', 'audio/mp4'],
  ['.aac', 'audio/aac'],
  ['.mp4', 'video/mp4'],
  ['.webm', 'video/webm'],
  ['.mov', 'video/quicktime'],
  ['.m4v', 'video/x-m4v'],
  ['.glb', 'model/gltf-binary'],
  ['.gltf', 'model/gltf+json; charset=utf-8'],
  ['.obj', 'text/plain; charset=utf-8'],
  ['.stl', 'model/stl'],
  ['.bin', 'application/octet-stream'],
  ['.ktx2', 'image/ktx2'],
  ['.glsl', 'text/plain; charset=utf-8'],
  ['.vert', 'text/plain; charset=utf-8'],
  ['.frag', 'text/plain; charset=utf-8'],
  ['.wgsl', 'text/plain; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.vtt', 'text/vtt; charset=utf-8'],
]

const STAGE_ASSET_MIME_TYPES = new Map<string, string>(ASSET_MIME_ENTRIES)
const STAGE_PRIMARY_MIME_TYPES = new Map<string, string>([
  ...ASSET_MIME_ENTRIES,
  ['.html', 'text/html; charset=utf-8'],
  ['.htm', 'text/html; charset=utf-8'],
  ['.pdf', 'application/pdf'],
  ['.md', 'text/markdown; charset=utf-8'],
  ['.markdown', 'text/markdown; charset=utf-8'],
  ['.csv', 'text/csv; charset=utf-8'],
  ['.tsv', 'text/tab-separated-values; charset=utf-8'],
  ['.mmd', 'text/plain; charset=utf-8'],
  ['.mermaid', 'text/plain; charset=utf-8'],
])

const PDF_CSP_POLICY = "default-src 'none'; object-src 'self'; frame-ancestors 'self'"

type ParsedByteRange =
  | { readonly kind: 'none' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'range'; readonly start: number; readonly end: number }

function jsonError(status: number, error: string, method: string): Response {
  return new Response(method === 'HEAD' ? null : JSON.stringify({ error }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

function closeFdQuietly(fd: number): void {
  try {
    closeSync(fd)
  } catch {
    return
  }
}

function excludeDirsForRoot(root: string, boardDir: string): readonly string[] {
  if (root.trim().length === 0) return []
  if (isSamePath(root, boardDir) || isPathWithin(boardDir, root)) return []
  return [boardDir]
}

function resolveRequestedRelativePath(
  artifact: StageArtifactView,
  rawAsset: string | null,
): string | null {
  try {
    const baseTarget = normalizeStageRelativePath(artifact.target)
    if (rawAsset === null) return baseTarget
    const assetRel = normalizeStageRelativePath(rawAsset)
    const parent = posix.dirname(baseTarget)
    const combined = parent === '.' ? assetRel : posix.join(parent, assetRel)
    return normalizeStageRelativePath(combined)
  } catch {
    return null
  }
}

function isExistingDirectory(dirPath: string): boolean {
  if (dirPath.trim().length === 0 || !existsSync(dirPath)) return false
  try {
    return statSync(dirPath).isDirectory()
  } catch {
    return false
  }
}

function resolveWorkspaceCandidates(
  board: Board,
  artifact: StageArtifactView,
): { readonly roots: readonly string[]; readonly isReleasedOrGone: boolean } {
  if (artifact.workspaceMode === 'inherit') {
    const seen = new Set<string>()
    const roots: string[] = []
    const addRoot = (rawPath: string | undefined): void => {
      if (rawPath === undefined || rawPath.trim().length === 0) return
      const resolved = resolve(rawPath)
      if (seen.has(resolved)) return
      seen.add(resolved)
      roots.push(resolved)
    }
    addRoot(board.workspaceRoot)
    for (const candidateMember of [board.member(artifact.member), board.coordinator()]) {
      if (candidateMember === null) continue
      for (const ws of memberWorkspacesOf(candidateMember)) {
        if (ws.kind === 'inherit') addRoot(ws.path)
      }
    }
    return { roots, isReleasedOrGone: false }
  }
  const owner = board.member(artifact.member)
  if (owner !== null && !owner.killed) {
    const ordered = memberWorkspacesOf(owner)
    const matching = ordered.filter((ws) => ws.kind === artifact.workspaceMode)
    const others = ordered.filter((ws) => ws.kind !== artifact.workspaceMode)
    const seen = new Set<string>()
    const existing: string[] = []
    for (const ws of [...matching, ...others]) {
      if (ws.path.length === 0 || seen.has(ws.path)) continue
      seen.add(ws.path)
      if (isExistingDirectory(ws.path)) existing.push(ws.path)
    }
    if (existing.length > 0) return { roots: existing, isReleasedOrGone: false }
  }
  return {
    roots: board.workspaceRoot.length > 0 ? [board.workspaceRoot] : [],
    isReleasedOrGone: true,
  }
}

function matchesIfNoneMatch(headerValue: string | null, etag: string): boolean {
  if (headerValue === null) return false
  const trimmed = headerValue.trim()
  if (trimmed.length === 0) return false
  for (const candidate of trimmed.split(',')) {
    const tag = candidate.trim()
    if (tag === '*' || tag === etag || tag === `W/${etag}`) return true
  }
  return false
}

function matchesIfRange(headerValue: string | null, etag: string): boolean {
  if (headerValue === null) return true
  const trimmed = headerValue.trim()
  return trimmed.length > 0 && !trimmed.startsWith('W/') && trimmed === etag
}

function parseByteRange(rangeHeader: string | null, size: number): ParsedByteRange {
  if (rangeHeader === null) return { kind: 'none' }
  const trimmed = rangeHeader.trim()
  if (!/^bytes=/i.test(trimmed)) return { kind: 'none' }
  const spec = trimmed.slice('bytes='.length).trim()
  if (spec.includes(',')) return { kind: 'none' }
  const parts = /^(\d*)-(\d*)$/.exec(spec)
  if (parts === null) return { kind: 'invalid' }
  const startRaw = parts[1] ?? ''
  const endRaw = parts[2] ?? ''
  if ((startRaw.length === 0 && endRaw.length === 0) || size <= 0) return { kind: 'invalid' }
  if (startRaw.length === 0) {
    const suffixLength = Number(endRaw)
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return { kind: 'invalid' }
    return { kind: 'range', start: Math.max(0, size - suffixLength), end: size - 1 }
  }
  const start = Number(startRaw)
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return { kind: 'invalid' }
  if (endRaw.length === 0) return { kind: 'range', start, end: size - 1 }
  const parsedEnd = Number(endRaw)
  if (!Number.isSafeInteger(parsedEnd) || parsedEnd < start) return { kind: 'invalid' }
  return { kind: 'range', start, end: Math.min(parsedEnd, size - 1) }
}

function toWebBodyStream(
  fd: number,
  range: { readonly start: number; readonly end: number },
  signal: AbortSignal,
): ReadableStream<Uint8Array> {
  const nodeStream = createReadStream('', {
    fd,
    autoClose: true,
    start: range.start,
    end: range.end,
  })
  const onAbort = (): void => {
    nodeStream.destroy()
  }
  if (signal.aborted) {
    nodeStream.destroy()
  } else {
    signal.addEventListener('abort', onAbort, { once: true })
    const detach = (): void => {
      signal.removeEventListener('abort', onAbort)
    }
    nodeStream.once('close', detach)
    nodeStream.once('error', detach)
  }
  return Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>
}

function buildContentHeaders(
  contentType: string,
  etag: string,
  ext: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-cache',
    'Accept-Ranges': 'bytes',
    ETag: etag,
  }
  if (ext === '.svg') {
    headers['Content-Security-Policy'] = 'sandbox'
  } else if (ext === '.html' || ext === '.htm') {
    headers['Content-Security-Policy'] = 'sandbox allow-scripts'
  } else if (ext === '.pdf') {
    headers['Content-Security-Policy'] = PDF_CSP_POLICY
    headers['Content-Disposition'] = 'inline'
  }
  return headers
}

function missingArtifactResponse(
  board: Board,
  artifact: StageArtifactView,
  rawAsset: string | null,
  isReleasedOrGone: boolean,
  method: string,
): Response {
  if (!isReleasedOrGone) return jsonError(404, 'stage asset file not found', method)
  if (rawAsset !== null && board.workspaceRoot.length > 0) {
    const baseTarget = resolveRequestedRelativePath(artifact, null)
    if (baseTarget !== null) {
      const baseInspect = inspectWorkspaceFile(board.workspaceRoot, baseTarget, {
        excludeDirs: excludeDirsForRoot(board.workspaceRoot, board.dir),
        rejectDotSegments: false,
        requireFile: true,
      })
      if (baseInspect.kind === 'escape' || baseInspect.kind === 'excluded') {
        return jsonError(403, 'stage asset path is not allowed', method)
      }
      if (baseInspect.kind === 'file') return jsonError(404, 'stage asset file not found', method)
    }
  }
  return jsonError(410, 'workspace released', method)
}

export function serveStageContent(board: Board, request: Request, url: URL): Response {
  if (request.signal.aborted) return jsonError(499, 'request aborted', request.method)
  const artifactId = url.searchParams.get('artifactId')?.trim() ?? ''
  if (artifactId.length === 0) return jsonError(404, 'stage artifactId is required', request.method)
  const artifact = board.stageArtifact(artifactId)
  if (artifact === null || artifact.kind === 'localhost') {
    return jsonError(404, 'stage artifact not found', request.method)
  }

  const hasAssetParam = url.searchParams.has('asset')
  if (hasAssetParam && artifact.kind !== 'html' && artifact.kind !== 'model3d') {
    return jsonError(
      403,
      'stage subresource assets are only allowed for html and model3d',
      request.method,
    )
  }
  const rawAsset = hasAssetParam ? (url.searchParams.get('asset') ?? '') : null
  const relPath = resolveRequestedRelativePath(artifact, rawAsset)
  if (relPath === null) return jsonError(403, 'stage asset path is not allowed', request.method)

  const ext = extname(relPath).toLowerCase()
  const contentType = (hasAssetParam ? STAGE_ASSET_MIME_TYPES : STAGE_PRIMARY_MIME_TYPES).get(ext)
  if (contentType === undefined) {
    return jsonError(403, 'stage asset MIME type is not allowed', request.method)
  }

  const { roots, isReleasedOrGone } = resolveWorkspaceCandidates(board, artifact)
  let opened: Extract<WorkspaceFileOpenResult, { readonly kind: 'open' }> | null = null
  for (const root of roots) {
    const result = openContainedFile(root, relPath, {
      excludeDirs: excludeDirsForRoot(root, board.dir),
      rejectDotSegments: hasAssetParam,
    })
    if (result.kind === 'escape' || result.kind === 'excluded') {
      return jsonError(403, 'stage asset path is not allowed', request.method)
    }
    if (result.kind === 'open') {
      opened = result
      break
    }
  }
  if (opened === null) {
    return missingArtifactResponse(board, artifact, rawAsset, isReleasedOrGone, request.method)
  }

  let fdTransferredToStream = false
  try {
    if (request.signal.aborted) return jsonError(499, 'request aborted', request.method)
    const etag = `"${String(artifact.revision)}-${String(opened.size)}-${String(Math.trunc(opened.mtimeMs))}"`
    const baseHeaders = buildContentHeaders(contentType, etag, ext)
    if (matchesIfNoneMatch(request.headers.get('if-none-match'), etag)) {
      return new Response(null, { status: 304, headers: baseHeaders })
    }
    const parsedRange = matchesIfRange(request.headers.get('if-range'), etag)
      ? parseByteRange(request.headers.get('range'), opened.size)
      : ({ kind: 'none' } as const)
    if (parsedRange.kind === 'invalid') {
      return new Response(null, {
        status: 416,
        headers: { ...baseHeaders, 'Content-Range': `bytes */${String(opened.size)}` },
      })
    }

    const isHead = request.method === 'HEAD'
    if (parsedRange.kind === 'range') {
      const length = parsedRange.end - parsedRange.start + 1
      const body = isHead
        ? null
        : toWebBodyStream(
            opened.fd,
            { start: parsedRange.start, end: parsedRange.end },
            request.signal,
          )
      if (!isHead) fdTransferredToStream = true
      return new Response(body, {
        status: 206,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes ${String(parsedRange.start)}-${String(parsedRange.end)}/${String(opened.size)}`,
          'Content-Length': String(length),
        },
      })
    }
    if (isHead || opened.size === 0) {
      return new Response(isHead ? null : new Uint8Array(0), {
        status: 200,
        headers: { ...baseHeaders, 'Content-Length': String(opened.size) },
      })
    }
    const body = toWebBodyStream(opened.fd, { start: 0, end: opened.size - 1 }, request.signal)
    fdTransferredToStream = true
    return new Response(body, {
      status: 200,
      headers: { ...baseHeaders, 'Content-Length': String(opened.size) },
    })
  } finally {
    if (!fdTransferredToStream) closeFdQuietly(opened.fd)
  }
}
