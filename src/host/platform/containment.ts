import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readlinkSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { readErrorCode } from './fs.ts'
import { isPathWithin, isSamePath } from './paths.ts'

export interface WorkspaceInspectOptions {
  readonly excludeDirs?: readonly string[]
  readonly rejectDotSegments?: boolean
}

export type WorkspaceFileInspection =
  | { readonly kind: 'escape' }
  | { readonly kind: 'excluded' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'not-file' }
  | {
      readonly kind: 'file'
      readonly path: string
      readonly size: number
      readonly mtimeMs: number
    }

export type WorkspaceFileOpenResult =
  | { readonly kind: 'escape' }
  | { readonly kind: 'excluded' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'not-file' }
  | {
      readonly kind: 'open'
      readonly fd: number
      readonly path: string
      readonly size: number
      readonly mtimeMs: number
    }

function tryRealpathNative(targetPath: string): string | null {
  try {
    return realpathSync.native(targetPath)
  } catch {
    return null
  }
}

const WINDOWS_RESERVED_SEGMENT_PATTERN = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu

function hasPathControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function splitRelativeSegments(relPath: string): readonly string[] | null {
  if (hasPathControlChar(relPath)) return null
  const unified = relPath.trim().replaceAll('\\', '/')
  if (unified.length === 0 || unified.startsWith('/') || /^[a-zA-Z]:/u.test(unified)) {
    return null
  }
  const segments: string[] = []
  for (const part of unified.split('/')) {
    if (part.length === 0 || part === '.') continue
    if (part === '..') return null
    if (
      part.includes(':') ||
      part.endsWith('.') ||
      part.endsWith(' ') ||
      WINDOWS_RESERVED_SEGMENT_PATTERN.test(part)
    ) {
      return null
    }
    segments.push(part)
  }
  return segments.length > 0 ? segments : null
}

function isWithinExcludedDir(candidatePath: string, excludedRoots: readonly string[]): boolean {
  for (const excluded of excludedRoots) {
    if (isSamePath(excluded, candidatePath) || isPathWithin(excluded, candidatePath)) {
      return true
    }
  }
  return false
}

export function canonicalizeExistingAncestor(targetPath: string): string {
  let current = resolve(targetPath)
  const tail: string[] = []
  while (true) {
    const canonical = tryRealpathNative(current)
    if (canonical !== null) {
      return tail.length > 0 ? join(canonical, ...tail.reverse()) : canonical
    }
    const parent = dirname(current)
    if (parent === current) return resolve(targetPath)
    tail.push(basename(current))
    current = parent
  }
}

function resolveExcludedRoots(excludeDirs: readonly string[] | undefined): readonly string[] {
  if (excludeDirs === undefined || excludeDirs.length === 0) return []
  const roots: string[] = []
  for (const rawDir of excludeDirs) {
    if (rawDir.trim().length === 0) continue
    roots.push(canonicalizeExistingAncestor(rawDir))
  }
  return roots
}

function inspectSymlink(
  realRoot: string,
  linkPath: string,
  excludedRoots: readonly string[],
): 'ok' | 'dangling' | 'escape' | 'excluded' {
  const realTarget = tryRealpathNative(linkPath)
  if (realTarget !== null) {
    if (!isPathWithin(realRoot, realTarget) && !isSamePath(realRoot, realTarget)) {
      return 'escape'
    }
    if (isWithinExcludedDir(realTarget, excludedRoots)) {
      return 'excluded'
    }
    return 'ok'
  }
  try {
    const linkTarget = readlinkSync(linkPath)
    const parentReal = tryRealpathNative(dirname(linkPath))
    if (parentReal === null) return 'escape'
    const resolvedTarget = canonicalizeExistingAncestor(resolve(parentReal, linkTarget))
    if (!isPathWithin(realRoot, resolvedTarget) && !isSamePath(realRoot, resolvedTarget)) {
      return 'escape'
    }
    if (isWithinExcludedDir(resolvedTarget, excludedRoots)) {
      return 'excluded'
    }
    return 'dangling'
  } catch {
    return 'escape'
  }
}

export function inspectWorkspaceFile(
  wsRoot: string,
  relPath: string,
  options: WorkspaceInspectOptions = {},
): WorkspaceFileInspection {
  if (wsRoot.trim().length === 0) return { kind: 'missing' }
  const segments = splitRelativeSegments(relPath)
  if (segments === null) return { kind: 'escape' }

  const rejectDotSegments = options.rejectDotSegments === true
  for (const segment of segments) {
    if (segment === '.git' || (rejectDotSegments && segment.startsWith('.'))) {
      return { kind: 'excluded' }
    }
  }

  const resolvedRoot = resolve(wsRoot)
  const realRoot = tryRealpathNative(resolvedRoot)
  if (realRoot === null) return { kind: 'missing' }
  try {
    if (!statSync(realRoot).isDirectory()) return { kind: 'missing' }
  } catch {
    return { kind: 'missing' }
  }

  const excludedRoots = resolveExcludedRoots(options.excludeDirs)
  let current = realRoot
  for (const segment of segments) {
    current = join(current, segment)
    if (isWithinExcludedDir(current, excludedRoots)) {
      return { kind: 'excluded' }
    }
    let lstat
    try {
      lstat = lstatSync(current)
    } catch (error) {
      const code = readErrorCode(error)
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        const lexicalTarget = resolve(realRoot, ...segments)
        if (isWithinExcludedDir(lexicalTarget, excludedRoots)) {
          return { kind: 'excluded' }
        }
        return { kind: 'missing' }
      }
      return { kind: 'escape' }
    }
    if (lstat.isSymbolicLink()) {
      const linkCheck = inspectSymlink(realRoot, current, excludedRoots)
      if (linkCheck === 'escape') return { kind: 'escape' }
      if (linkCheck === 'excluded') return { kind: 'excluded' }
      if (linkCheck === 'dangling') return { kind: 'missing' }
    }
  }

  const canonicalLeaf = tryRealpathNative(current)
  if (canonicalLeaf === null) return { kind: 'escape' }
  if (!isPathWithin(realRoot, canonicalLeaf)) return { kind: 'escape' }
  if (isWithinExcludedDir(canonicalLeaf, excludedRoots)) {
    return { kind: 'excluded' }
  }

  try {
    const st = statSync(canonicalLeaf)
    if (!st.isFile()) return { kind: 'not-file' }
    return { kind: 'file', path: canonicalLeaf, size: st.size, mtimeMs: st.mtimeMs }
  } catch {
    return { kind: 'missing' }
  }
}

export function isExistingDirectory(dirPath: string): boolean {
  try {
    return dirPath.trim().length > 0 && statSync(dirPath).isDirectory()
  } catch {
    return false
  }
}

export function excludeDirsForRoot(root: string, boardDir: string | undefined): readonly string[] {
  return root.trim().length > 0 &&
    boardDir !== undefined &&
    !isSamePath(root, boardDir) &&
    !isPathWithin(boardDir, root)
    ? [boardDir]
    : []
}

export function openContainedFile(
  wsRoot: string,
  relPath: string,
  options: WorkspaceInspectOptions = {},
): WorkspaceFileOpenResult {
  const inspected = inspectWorkspaceFile(wsRoot, relPath, options)
  if (inspected.kind !== 'file') return inspected

  const realRoot = tryRealpathNative(resolve(wsRoot))
  if (realRoot === null) return { kind: 'missing' }

  let fd: number
  try {
    fd = openSync(inspected.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  } catch (error) {
    const code = readErrorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing' }
    return { kind: 'escape' }
  }

  try {
    const fdStat = fstatSync(fd)
    if (!fdStat.isFile()) {
      closeSync(fd)
      return { kind: 'not-file' }
    }
    const verifiedPath = tryRealpathNative(inspected.path)
    if (
      verifiedPath === null ||
      verifiedPath !== inspected.path ||
      !isPathWithin(realRoot, verifiedPath)
    ) {
      closeSync(fd)
      return { kind: 'escape' }
    }
    const pathStat = statSync(verifiedPath)
    if (fdStat.ino !== pathStat.ino || fdStat.dev !== pathStat.dev) {
      closeSync(fd)
      return { kind: 'escape' }
    }
    return {
      kind: 'open',
      fd,
      path: verifiedPath,
      size: fdStat.size,
      mtimeMs: fdStat.mtimeMs,
    }
  } catch {
    try {
      closeSync(fd)
    } catch {
      return { kind: 'escape' }
    }
    return { kind: 'escape' }
  }
}
