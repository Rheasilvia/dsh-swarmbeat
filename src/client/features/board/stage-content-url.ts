import { normalizeStageRelativePath } from '@shared'
import { resolveSwarmApiBasePath } from '@client/state/board-sync'
import {
  buildMermaidViewerSrcDoc,
  buildModel3dViewerSrcDoc,
  detectHostColorTheme,
  hasStageMessageType,
  injectSandboxedHtmlPrelude,
  readBoundedResponseBuffer,
  resolveModel3dFormat,
  type MermaidViewerOptions,
  type Model3dFormat,
  type Model3dViewerLabels,
  type Model3dViewerOptions,
} from './stage-sandbox-templates.ts'

export {
  buildMermaidViewerSrcDoc,
  buildModel3dViewerSrcDoc,
  detectHostColorTheme,
  hasStageMessageType,
  readBoundedResponseBuffer,
  resolveModel3dFormat,
  type MermaidViewerOptions,
  type Model3dFormat,
  type Model3dViewerLabels,
  type Model3dViewerOptions,
}

export interface StageContentUrlParams {
  readonly swarmId: string
  readonly artifactId: string
  readonly asset?: string
  readonly revision?: number
  readonly basePath?: string
}

export interface ResolvedStageAsset {
  readonly text?: string
  readonly dataUrl: string
  readonly contentType: string
}

export const MAX_INLINE_ASSET_COUNT = 24
export const MAX_INLINE_SINGLE_ASSET_BYTES = 512 * 1024
export const MAX_INLINE_TOTAL_BYTES = 2 * 1024 * 1024
const MAX_CONCURRENT_ASSET_FETCHES = 3

const SCHEME_OR_SPECIAL_PREFIX = /^(?:#|\/\/|\/|\\)/
const URL_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/u
const LINK_TAG_PATTERN =
  /<link\b([^>]*?[\s"'/]href\s*=\s*)(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))([^>]*)>/gi
const SCRIPT_TAG_PATTERN =
  /<script\b([^>]*?[\s"'/]src\s*=\s*)(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))([^>]*)>\s*<\/script>/gi
const MEDIA_SRC_TAG_PATTERN =
  /(<(?:img|audio|video|source|track|embed)\b[^>]*?[\s"'/]src\s*=\s*)(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))([^>]*>)/gi
const CSS_URL_PATTERN = /url\(\s*(?:"([^"]+)"|'([^']+)'|([^)"'\s]+))\s*\)/gi
const MODULE_IMPORT_PATTERN =
  /(\b(?:import|export)\b[^;]*?\bfrom\s*|(?:^|;)\s*import\s*)(["'])([^"']+)\2/gm

export function buildStageContentUrl({
  swarmId,
  artifactId,
  asset,
  revision,
  basePath,
}: StageContentUrlParams): string {
  const search = new URLSearchParams({ swarmId, artifactId })
  if (asset !== undefined && asset.length > 0) {
    search.set('asset', asset)
  }
  if (revision !== undefined) {
    search.set('v', String(revision))
  }
  return `${resolveSwarmApiBasePath(basePath)}/stage/content?${search.toString()}`
}

export function normalizeRelativeStageAssetRef(
  rawRef: string,
  baseAssetPath?: string,
): string | null {
  const trimmed = rawRef.trim()
  if (
    trimmed.length === 0 ||
    SCHEME_OR_SPECIAL_PREFIX.test(trimmed) ||
    URL_SCHEME_PATTERN.test(trimmed)
  ) {
    return null
  }
  const clean = trimmed.split(/[?#]/, 1)[0] ?? ''
  if (clean.length === 0) return null
  try {
    if (baseAssetPath === undefined) {
      return normalizeStageRelativePath(clean)
    }
    const baseNormalized = normalizeStageRelativePath(baseAssetPath)
    const baseParts = baseNormalized.split('/')
    baseParts.pop()
    for (const part of clean.replaceAll('\\', '/').split('/')) {
      if (part.length === 0 || part === '.') continue
      if (part === '..') {
        if (baseParts.length === 0) return null
        baseParts.pop()
        continue
      }
      baseParts.push(part)
    }
    if (baseParts.length === 0) return null
    return normalizeStageRelativePath(baseParts.join('/'))
  } catch {
    return null
  }
}

export function extractRelativeHtmlAssetRefs(html: string): readonly string[] {
  const seen = new Set<string>()
  const addRef = (raw: string | undefined): void => {
    if (raw === undefined) return
    const normalized = normalizeRelativeStageAssetRef(raw)
    if (normalized !== null) seen.add(normalized)
  }
  for (const p of [LINK_TAG_PATTERN, SCRIPT_TAG_PATTERN, MEDIA_SRC_TAG_PATTERN]) {
    for (const m of html.matchAll(p)) addRef(m[2] ?? m[3] ?? m[4])
  }
  for (const m of html.matchAll(CSS_URL_PATTERN)) addRef(m[1] ?? m[2] ?? m[3])
  return [...seen]
}

export function extractRelativeTransitiveAssetRefs(
  assetPath: string,
  asset: ResolvedStageAsset,
): readonly string[] {
  if (asset.text === undefined) return []
  const seen = new Set<string>()
  const addRef = (raw: string | undefined): void => {
    if (raw === undefined) return
    const resolved = normalizeRelativeStageAssetRef(raw, assetPath)
    if (resolved !== null) seen.add(resolved)
  }
  const lower = assetPath.toLowerCase()
  const isCss = /text\/css/i.test(asset.contentType) || lower.endsWith('.css')
  const isJs = /javascript/i.test(asset.contentType) || /\.(?:js|mjs)$/u.test(lower)
  if (isCss) {
    for (const match of asset.text.matchAll(CSS_URL_PATTERN)) {
      addRef(match[1] ?? match[2] ?? match[3])
    }
  }
  if (isJs) {
    for (const match of asset.text.matchAll(MODULE_IMPORT_PATTERN)) {
      addRef(match[3])
    }
  }
  return [...seen]
}

export function toBase64DataUrl(buffer: ArrayBuffer, contentType: string): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length))
    binary += String.fromCharCode(...chunk)
  }
  const compactType = contentType.replace(/\s+/gu, '')
  const mime = compactType.length > 0 ? compactType : 'application/octet-stream'
  return `data:${mime};base64,${btoa(binary)}`
}

export async function resolveSiblingAssets(
  refs: readonly string[],
  swarmId: string,
  artifactId: string,
  revision: number,
  fetchFn: typeof fetch,
  signal: AbortSignal,
): Promise<Map<string, ResolvedStageAsset>> {
  const resolved = new Map<string, ResolvedStageAsset>()
  const seen = new Set<string>()
  let totalBytes = 0

  const appendBatch = async (batchRefs: readonly string[]): Promise<void> => {
    const slotsLeft = MAX_INLINE_ASSET_COUNT - resolved.size
    if (slotsLeft <= 0) return
    const toFetch = batchRefs
      .filter((ref) => {
        if (seen.has(ref)) return false
        seen.add(ref)
        return true
      })
      .slice(0, slotsLeft)
    if (toFetch.length === 0) return
    const fetched: Array<{
      readonly assetPath: string
      readonly buffer: ArrayBuffer
      readonly contentType: string
    } | null> = Array.from({ length: toFetch.length }, () => null)
    let nextIndex = 0
    const workerCount = Math.min(MAX_CONCURRENT_ASSET_FETCHES, toFetch.length)
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (!signal.aborted) {
          const index = nextIndex
          if (index >= toFetch.length) return
          nextIndex += 1
          const assetPath = toFetch[index]!
          try {
            const assetUrl = buildStageContentUrl({
              swarmId,
              artifactId,
              asset: assetPath,
              revision,
            })
            const resp = await fetchFn(assetUrl, { method: 'GET', cache: 'no-store', signal })
            if (!resp.ok) continue
            const buffer = await readBoundedResponseBuffer(resp, MAX_INLINE_SINGLE_ASSET_BYTES)
            if (buffer === 'too-large') continue
            const contentType = resp.headers.get('content-type') ?? 'application/octet-stream'
            fetched[index] = { assetPath, buffer, contentType }
          } catch {
            fetched[index] = null
          }
        }
      }),
    )
    for (const item of fetched) {
      if (item === null || resolved.size >= MAX_INLINE_ASSET_COUNT) continue
      if (totalBytes + item.buffer.byteLength > MAX_INLINE_TOTAL_BYTES) continue
      totalBytes += item.buffer.byteLength
      const isText = /text\/|javascript|json|svg/.test(item.contentType)
      resolved.set(item.assetPath, {
        dataUrl: toBase64DataUrl(item.buffer, item.contentType),
        contentType: item.contentType,
        ...(isText ? { text: new TextDecoder().decode(item.buffer) } : {}),
      })
    }
  }

  await appendBatch(refs)
  if (signal.aborted || resolved.size >= MAX_INLINE_ASSET_COUNT) {
    return resolved
  }

  const transitiveRefs = [...resolved.entries()].flatMap(([assetPath, asset]) =>
    extractRelativeTransitiveAssetRefs(assetPath, asset).filter((ref) => !seen.has(ref)),
  )
  if (transitiveRefs.length > 0) {
    await appendBatch(transitiveRefs)
  }
  return resolved
}

function lookupAsset(
  assets: ReadonlyMap<string, ResolvedStageAsset>,
  raw: string | undefined,
  baseAssetPath?: string,
): ResolvedStageAsset | undefined {
  if (raw === undefined) return undefined
  const norm = normalizeRelativeStageAssetRef(raw, baseAssetPath)
  return norm !== null ? assets.get(norm) : undefined
}

function escapeInlineTagText(source: string, tagName: 'style' | 'script'): string {
  const pattern = tagName === 'style' ? /<\/style/gi : /<\/script/gi
  return source.replace(pattern, `<\\/${tagName}`)
}

function rewriteCssUrls(
  cssText: string,
  assets: ReadonlyMap<string, ResolvedStageAsset>,
  baseAssetPath?: string,
): string {
  return cssText.replace(CSS_URL_PATTERN, (full, q1?: string, q2?: string, q3?: string) => {
    const asset = lookupAsset(assets, q1 ?? q2 ?? q3, baseAssetPath)
    return asset !== undefined ? `url("${asset.dataUrl}")` : full
  })
}

function rewriteModuleImports(
  jsText: string,
  assets: ReadonlyMap<string, ResolvedStageAsset>,
  baseAssetPath?: string,
): string {
  return jsText.replace(
    MODULE_IMPORT_PATTERN,
    (full, prefix: string, quote: string, spec: string) => {
      const asset = lookupAsset(assets, spec, baseAssetPath)
      return asset !== undefined ? `${prefix}${quote}${asset.dataUrl}${quote}` : full
    },
  )
}

export function prepareSandboxedHtmlDocument(
  html: string,
  assets: ReadonlyMap<string, ResolvedStageAsset>,
): string {
  let out = html.replace(
    LINK_TAG_PATTERN,
    (full, beforeHref: string, q1?: string, q2?: string, q3?: string, afterHref: string = '') => {
      const raw = q1 ?? q2 ?? q3 ?? ''
      const asset = lookupAsset(assets, raw)
      if (asset === undefined) return full
      const attrs = `${beforeHref}${afterHref}`
      const isStylesheet =
        /\brel\s*=\s*['"]?stylesheet\b/i.test(attrs) || /\.css(?:[?#]|$)/i.test(raw)
      if (isStylesheet && asset.text !== undefined) {
        const assetPath = normalizeRelativeStageAssetRef(raw) ?? undefined
        return `<style>${escapeInlineTagText(rewriteCssUrls(asset.text, assets, assetPath), 'style')}</style>`
      }
      return `<link${beforeHref}"${asset.dataUrl}"${afterHref}>`
    },
  )

  out = out.replace(
    SCRIPT_TAG_PATTERN,
    (full, beforeSrc: string, q1?: string, q2?: string, q3?: string, afterSrc: string = '') => {
      const raw = q1 ?? q2 ?? q3
      const asset = lookupAsset(assets, raw)
      if (asset === undefined || asset.text === undefined) return full
      const cleanBefore = beforeSrc.replace(/[\s/]*src\s*=\s*$/i, '')
      const attrs = `${cleanBefore}${afterSrc}`.trim()
      const openTag = attrs.length > 0 ? `<script ${attrs}>` : '<script>'
      const assetPath =
        raw !== undefined ? (normalizeRelativeStageAssetRef(raw) ?? undefined) : undefined
      const body = /\btype\s*=\s*['"]?module\b/i.test(attrs)
        ? rewriteModuleImports(asset.text, assets, assetPath)
        : asset.text
      return `${openTag}${escapeInlineTagText(body, 'script')}</script>`
    },
  )

  out = out.replace(
    MEDIA_SRC_TAG_PATTERN,
    (full, prefix: string, q1?: string, q2?: string, q3?: string, suffix: string = '') => {
      const asset = lookupAsset(assets, q1 ?? q2 ?? q3)
      return asset !== undefined ? `${prefix}"${asset.dataUrl}"${suffix}` : full
    },
  )

  out = rewriteCssUrls(out, assets)
  return injectSandboxedHtmlPrelude(out)
}
