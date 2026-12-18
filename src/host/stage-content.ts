import {
  createReadStream,
  existsSync,
  lstatSync,
  readlinkSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { dirname, extname, join, posix, resolve } from 'node:path'
import { Readable } from 'node:stream'
import type { Board } from '@host/board'
import { canonicalizePath, isPathWithin, isSamePath, readErrorCode } from '@host/platform'
import { memberWorkspacesOf, normalizeStageRelativePath, type StageArtifactView } from '@shared'

const STAGE_MIME_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json; charset=utf-8',
  '.obj': 'text/plain; charset=utf-8',
  '.stl': 'model/stl',
  '.bin': 'application/octet-stream',
  '.ktx2': 'image/ktx2',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.pdf': 'application/pdf',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.glsl': 'text/plain; charset=utf-8',
  '.vert': 'text/plain; charset=utf-8',
  '.frag': 'text/plain; charset=utf-8',
  '.wgsl': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.mmd': 'text/plain; charset=utf-8',
  '.mermaid': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
}

const SANDBOXED_MIME_EXTENSIONS = new Set(['.html', '.htm', '.svg'])

type CandidateInspection =
  | { readonly kind: 'escape' }
  | { readonly kind: 'missing' }
  | {
      readonly kind: 'file'
      readonly path: string
      readonly size: number
      readonly mtimeMs: number
    }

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

function collectInheritWorkspaceRoots(
  board: Board,
  artifact: StageArtifactView,
): readonly string[] {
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
  return roots
}

function resolveWorkspaceCandidates(
  board: Board,
  artifact: StageArtifactView,
): { readonly roots: readonly string[]; readonly isReleasedOrGone: boolean } {
  if (artifact.workspaceMode === 'inherit') {
    return { roots: collectInheritWorkspaceRoots(board, artifact), isReleasedOrGone: false }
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
      if (existsSync(ws.path)) existing.push(ws.path)
    }
    if (existing.length > 0) {
      return { roots: existing, isReleasedOrGone: false }
    }
  }
  return { roots: [board.workspaceRoot], isReleasedOrGone: true }
}

function isSymlinkWithinWorkspace(
  realRoot: string,
  linkPath: string,
): 'ok' | 'dangling' | 'escape' {
  try {
    const realTarget = realpathSync.native(linkPath)
    if (isPathWithin(realRoot, realTarget) || isSamePath(realRoot, realTarget)) {
      return 'ok'
    }
    return 'escape'
  } catch {
    try {
      const linkTarget = readlinkSync(linkPath)
      const resolvedTarget = resolve(canonicalizePath(dirname(linkPath)), linkTarget)
      if (isPathWithin(realRoot, resolvedTarget) || isSamePath(realRoot, resolvedTarget)) {
        return 'dangling'
      }
      return 'escape'
    } catch {
      return 'escape'
    }
  }
}

function inspectCandidateInWorkspace(wsRoot: string, relPath: string): CandidateInspection {
  const resolvedRoot = resolve(wsRoot)
  if (!existsSync(resolvedRoot)) return { kind: 'missing' }
  const realRoot = canonicalizePath(resolvedRoot)

  let current = resolvedRoot
  for (const segment of relPath.split('/')) {
    current = join(current, segment)
    let lstat
    try {
      lstat = lstatSync(current)
    } catch (error) {
      const code = readErrorCode(error)
      return code === 'ENOENT' || code === 'ENOTDIR' ? { kind: 'missing' } : { kind: 'escape' }
    }
    if (lstat.isSymbolicLink()) {
      const linkCheck = isSymlinkWithinWorkspace(realRoot, current)
      if (linkCheck === 'escape') return { kind: 'escape' }
      if (linkCheck === 'dangling') return { kind: 'missing' }
    }
  }

  const canonicalLeaf = canonicalizePath(current)
  if (!isPathWithin(realRoot, canonicalLeaf)) {
    return { kind: 'escape' }
  }
  try {
    const st = statSync(canonicalLeaf)
    if (!st.isFile()) return { kind: 'missing' }
    return { kind: 'file', path: canonicalLeaf, size: st.size, mtimeMs: st.mtimeMs }
  } catch {
    return { kind: 'missing' }
  }
}

function matchesIfNoneMatch(headerValue: string | null, etag: string): boolean {
  if (headerValue === null) return false
  const trimmed = headerValue.trim()
  if (trimmed.length === 0) return false
  for (const candidate of trimmed.split(',')) {
    const tag = candidate.trim()
    if (tag === '*' || tag === etag || tag === `W/${etag}`) {
      return true
    }
  }
  return false
}

function parseByteRange(rangeHeader: string | null, size: number): ParsedByteRange {
  if (rangeHeader === null) return { kind: 'none' }
  const trimmed = rangeHeader.trim()
  const match = /^bytes=(.+)$/i.exec(trimmed)
  if (match === null) return { kind: 'invalid' }
  const spec = (match[1] ?? '').trim()
  if (spec.includes(',')) return { kind: 'invalid' }
  const parts = /^(\d*)-(\d*)$/.exec(spec)
  if (parts === null) return { kind: 'invalid' }
  const startRaw = parts[1] ?? ''
  const endRaw = parts[2] ?? ''
  if (startRaw.length === 0 && endRaw.length === 0) return { kind: 'invalid' }
  if (size <= 0) return { kind: 'invalid' }

  if (startRaw.length === 0) {
    const suffixLength = Number(endRaw)
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return { kind: 'invalid' }
    const start = Math.max(0, size - suffixLength)
    return { kind: 'range', start, end: size - 1 }
  }

  const start = Number(startRaw)
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return { kind: 'invalid' }
  if (endRaw.length === 0) {
    return { kind: 'range', start, end: size - 1 }
  }
  const parsedEnd = Number(endRaw)
  if (!Number.isSafeInteger(parsedEnd) || parsedEnd < start) return { kind: 'invalid' }
  return { kind: 'range', start, end: Math.min(parsedEnd, size - 1) }
}

function toWebBodyStream(
  filePath: string,
  range?: { readonly start: number; readonly end: number },
): ReadableStream<Uint8Array> {
  const nodeStream =
    range !== undefined
      ? createReadStream(filePath, { start: range.start, end: range.end })
      : createReadStream(filePath)
  return Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>
}

export function serveStageContent(board: Board, request: Request, url: URL): Response {
  const artifactId = url.searchParams.get('artifactId')?.trim() ?? ''
  if (artifactId.length === 0) {
    return jsonError(404, 'stage artifactId is required', request.method)
  }

  const snapshot = board.stageSnapshot()
  const artifact = snapshot.artifacts.find((item) => item.id === artifactId)
  if (artifact === undefined || artifact.kind === 'localhost') {
    return jsonError(404, 'stage artifact not found', request.method)
  }

  const hasAssetParam = url.searchParams.has('asset')
  const rawAsset = hasAssetParam ? (url.searchParams.get('asset') ?? '') : null
  const relPath = resolveRequestedRelativePath(artifact, rawAsset)
  if (relPath === null) {
    return jsonError(403, 'stage asset path is not allowed', request.method)
  }

  const ext = extname(relPath).toLowerCase()
  const contentType = STAGE_MIME_TYPES[ext]
  if (contentType === undefined) {
    return jsonError(403, 'stage asset MIME type is not allowed', request.method)
  }

  const { roots, isReleasedOrGone } = resolveWorkspaceCandidates(board, artifact)
  let foundFile: Extract<CandidateInspection, { readonly kind: 'file' }> | null = null
  for (const root of roots) {
    const inspected = inspectCandidateInWorkspace(root, relPath)
    if (inspected.kind === 'escape') {
      return jsonError(403, 'stage asset path escapes workspace', request.method)
    }
    if (inspected.kind === 'file') {
      foundFile = inspected
      break
    }
  }

  if (foundFile === null) {
    if (isReleasedOrGone) {
      const baseTarget = resolveRequestedRelativePath(artifact, null)
      const mainExistsInRoot =
        rawAsset !== null &&
        baseTarget !== null &&
        inspectCandidateInWorkspace(board.workspaceRoot, baseTarget).kind === 'file'
      if (mainExistsInRoot) {
        return jsonError(404, 'stage asset file not found', request.method)
      }
      board.refreshStageReleaseState()
      return jsonError(410, 'workspace released', request.method)
    }
    return jsonError(404, 'stage asset file not found', request.method)
  }

  const etag = `"${String(artifact.revision)}-${String(foundFile.size)}-${String(Math.trunc(foundFile.mtimeMs))}"`
  const baseHeaders: Record<string, string> = {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-cache',
    'Accept-Ranges': 'bytes',
    ETag: etag,
  }
  if (SANDBOXED_MIME_EXTENSIONS.has(ext)) {
    baseHeaders['Content-Security-Policy'] = 'sandbox allow-scripts'
  }
  if (ext === '.pdf') {
    baseHeaders['Content-Disposition'] = 'inline'
  }

  if (matchesIfNoneMatch(request.headers.get('if-none-match'), etag)) {
    return new Response(null, { status: 304, headers: baseHeaders })
  }

  const parsedRange = parseByteRange(request.headers.get('range'), foundFile.size)
  if (parsedRange.kind === 'invalid') {
    return new Response(null, {
      status: 416,
      headers: {
        ...baseHeaders,
        'Content-Range': `bytes */${String(foundFile.size)}`,
      },
    })
  }

  const isHead = request.method === 'HEAD'
  if (parsedRange.kind === 'range') {
    const length = parsedRange.end - parsedRange.start + 1
    return new Response(
      isHead
        ? null
        : toWebBodyStream(foundFile.path, { start: parsedRange.start, end: parsedRange.end }),
      {
        status: 206,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes ${String(parsedRange.start)}-${String(parsedRange.end)}/${String(foundFile.size)}`,
          'Content-Length': String(length),
        },
      },
    )
  }

  return new Response(isHead ? null : toWebBodyStream(foundFile.path), {
    status: 200,
    headers: {
      ...baseHeaders,
      'Content-Length': String(foundFile.size),
    },
  })
}
