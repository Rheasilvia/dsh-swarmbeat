import { STAGE_ARTIFACT_KINDS } from './constants.ts'
import type { StageArtifactKind, StageArtifactView } from './types.ts'

const LOOPBACK_AUTHORITY_PATTERN =
  /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})(?:[/?#]|$)/i

export function normalizeStageLoopbackUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  const match = LOOPBACK_AUTHORITY_PATTERN.exec(trimmed)
  if (match === null) {
    throw new Error(
      'stage_artifact url must use http://localhost:<port>, http://127.0.0.1:<port>, or http://[::1]:<port>',
    )
  }
  const portNum = Number(match[2])
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    throw new Error('stage_artifact url port must be 1..65535')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('stage_artifact url is malformed')
  }
  if (parsed.protocol !== 'http:' || parsed.username !== '' || parsed.password !== '') {
    throw new Error('stage_artifact url must be plain http without credentials')
  }
  const host = parsed.hostname.toLowerCase()
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]') {
    throw new Error('stage_artifact url must target localhost, 127.0.0.1, or [::1]')
  }
  const origin = `http://${host}:${String(portNum)}`
  if (parsed.pathname === '/' && parsed.search === '' && parsed.hash === '') {
    return origin
  }
  return `${origin}${parsed.pathname}${parsed.search}${parsed.hash}`
}

export function isAllowedStageLoopbackUrl(rawUrl: string): boolean {
  try {
    normalizeStageLoopbackUrl(rawUrl)
    return true
  } catch {
    return false
  }
}

const WINDOWS_DRIVE_PATTERN = /^[a-zA-Z]:/u
const URL_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/u
const WINDOWS_RESERVED_NAME_PATTERN = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu

export function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) {
      return true
    }
  }
  return false
}

export function parseRelativePathSegments(
  rawPath: string,
  allowUrlScheme = false,
): readonly string[] {
  if (hasControlChar(rawPath)) {
    throw new Error('stage_artifact path must not contain control characters')
  }
  const unified = rawPath.trim().replaceAll('\\', '/')
  if (
    !unified ||
    unified.startsWith('/') ||
    WINDOWS_DRIVE_PATTERN.test(unified) ||
    (!allowUrlScheme && URL_SCHEME_PATTERN.test(unified))
  ) {
    throw new Error('stage_artifact path must be workspace-relative')
  }
  const segments: string[] = []
  for (const part of unified.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') throw new Error('stage_artifact path must not use ..')
    if (part.includes(':') || part.endsWith('.') || part.endsWith(' ')) {
      throw new Error('stage_artifact path segment is invalid')
    }
    if (WINDOWS_RESERVED_NAME_PATTERN.test(part)) {
      throw new Error('stage_artifact path must not contain reserved device names')
    }
    segments.push(part)
  }
  if (!segments.length) throw new Error('stage_artifact path must not be empty')
  return segments
}

const STAGE_EXTENSION_MAP = new Map<string, Exclude<StageArtifactKind, 'localhost'>>()
for (const [kind, exts] of [
  ['image', 'png jpg jpeg webp gif bmp avif ico'],
  ['svg', 'svg'],
  ['audio', 'mp3 wav ogg flac m4a aac'],
  ['video', 'mp4 webm mov m4v'],
  ['model3d', 'glb gltf obj stl'],
  ['html', 'html htm'],
  ['pdf', 'pdf'],
  ['markdown', 'md markdown'],
  ['data', 'csv tsv json'],
  ['mermaid', 'mmd mermaid'],
  [
    'code',
    'ts tsx mts cts js jsx mjs cjs py go rs java kt c cc cpp h hpp cs rb php swift sh bash zsh sql css scss less xml yaml yml toml ini env dockerfile graphql proto vue svelte diff patch',
  ],
] as const) {
  for (const ext of exts.split(' ')) STAGE_EXTENSION_MAP.set(`.${ext}`, kind)
}

export const SUPPORTED_STAGE_EXTENSIONS: readonly string[] = [...STAGE_EXTENSION_MAP.keys()]

const PASSIVE_WATCH_STAGE_KINDS = new Set<StageArtifactKind>([
  'image',
  'svg',
  'audio',
  'video',
  'model3d',
  'html',
])

const PASSIVE_IGNORED_DIR_SEGMENTS = new Set([
  'tmp',
  'temp',
  'cache',
  'caches',
  'scratch',
  'reference',
  'references',
  'download',
  'downloads',
])

const PASSIVE_IGNORED_TERMS = ['placeholder', 'corrupt'] as const

function isPassiveIgnoredChineseDirSegment(segment: string): boolean {
  return segment.endsWith('缓存') || segment.startsWith('临时') || segment.endsWith('临时')
}

export function isPassiveWatchStageKind(kind: StageArtifactKind | null): boolean {
  return kind !== null && PASSIVE_WATCH_STAGE_KINDS.has(kind)
}

export function isPassiveIgnoredStageTarget(relPosix: string, isDirectory = false): boolean {
  if (relPosix.length === 0) return false
  const segments = relPosix
    .replaceAll('\\', '/')
    .split('/')
    .filter((segment) => segment.length > 0 && segment !== '.')
  if (segments.length === 0) return false
  const dirSegments = isDirectory ? segments : segments.slice(0, -1)
  for (const segment of dirSegments) {
    if (segment.startsWith('.')) return true
    const lowerDir = segment.toLowerCase()
    if (PASSIVE_IGNORED_DIR_SEGMENTS.has(lowerDir)) return true
    if (
      lowerDir.endsWith('_tmp') ||
      lowerDir.endsWith('-tmp') ||
      lowerDir.endsWith('_cache') ||
      lowerDir.endsWith('-cache')
    ) {
      return true
    }
    if (isPassiveIgnoredChineseDirSegment(segment)) return true
    if (PASSIVE_IGNORED_TERMS.some((term) => lowerDir.includes(term))) return true
  }
  if (isDirectory) return false
  const fileName = segments[segments.length - 1] ?? ''
  if (fileName.startsWith('.')) return true
  const lowerName = fileName.toLowerCase()
  return PASSIVE_IGNORED_TERMS.some((term) => lowerName.includes(term))
}

export function normalizeStageRelativePath(rawPath: string): string {
  return parseRelativePathSegments(rawPath).join('/')
}

export function inferStageArtifactKind(target: string, isUrl = false): StageArtifactKind | null {
  if (isUrl || isAllowedStageLoopbackUrl(target)) {
    return 'localhost'
  }
  const clean = target.trim().replaceAll('\\', '/')
  const lastSlash = clean.lastIndexOf('/')
  const fileName = lastSlash >= 0 ? clean.slice(lastSlash + 1) : clean
  const dot = fileName.lastIndexOf('.')
  if (dot < 0) return null
  return STAGE_EXTENSION_MAP.get(fileName.slice(dot).toLowerCase()) ?? null
}

export function createStageArtifactDedupeKey(
  memberWorkspace: string,
  normalizedTarget: string,
): string {
  const ws = memberWorkspace.trim().toLowerCase()
  if (ws.length === 0) {
    throw new Error('stage_artifact memberWorkspace must not be empty')
  }
  const canonicalTarget = isAllowedStageLoopbackUrl(normalizedTarget)
    ? normalizeStageLoopbackUrl(normalizedTarget)
    : normalizeStageRelativePath(normalizedTarget)
  return `${ws}:${canonicalTarget}`
}

export function defaultStageArtifactTitle(target: string, isUrl = false): string {
  if (isUrl || isAllowedStageLoopbackUrl(target)) {
    return normalizeStageLoopbackUrl(target).replace(/^http:\/\//, '')
  }
  const normalized = normalizeStageRelativePath(target)
  const slash = normalized.lastIndexOf('/')
  return slash >= 0 ? normalized.slice(slash + 1) : normalized
}

export function formatStageRevision(revision: number): string {
  return `r${String(revision)}`
}

export function isStageArtifactKind(value: unknown): value is StageArtifactKind {
  return typeof value === 'string' && (STAGE_ARTIFACT_KINDS as readonly string[]).includes(value)
}

export function isExplicitStageArtifact(
  artifact: Pick<StageArtifactView, 'explicit' | 'source'>,
): boolean {
  return (
    artifact.explicit === true || (artifact.explicit === undefined && artifact.source === 'publish')
  )
}
