import { normalizeStageRelativePath } from '@shared'
import {
  buildMermaidViewerSrcDoc,
  buildModel3dViewerSrcDoc,
  resolveModel3dFormat,
  SANDBOX_FETCH_BRIDGE_SCRIPT,
  type Model3dFormat,
} from './stage-sandbox-templates.ts'

export {
  buildMermaidViewerSrcDoc,
  buildModel3dViewerSrcDoc,
  resolveModel3dFormat,
  type Model3dFormat,
}

export interface StageContentUrlParams {
  readonly swarmId: string
  readonly artifactId: string
  readonly asset?: string
  readonly revision?: number
}

export interface ResolvedStageAsset {
  readonly text?: string
  readonly dataUrl: string
  readonly contentType: string
}

const SCHEME_OR_SPECIAL_PREFIX = /^(?:#|\/\/|data:|blob:|javascript:|mailto:|about:)/i
const URL_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/u
const LINK_TAG_PATTERN = /<link\b([^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))[^>]*)>/gi
const SCRIPT_TAG_PATTERN =
  /<script\b([^>]*)\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))([^>]*)>\s*<\/script>/gi
const MEDIA_SRC_TAG_PATTERN =
  /(<(?:img|audio|video|source|track|embed)\b[^>]*\bsrc\s*=\s*)(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))([^>]*>)/gi
const CSS_URL_PATTERN = /url\(\s*(?:"([^"]+)"|'([^']+)'|([^)"'\s]+))\s*\)/gi
const MODULE_IMPORT_PATTERN =
  /(\b(?:import|export)\b[\s\S]*?\bfrom\s*|^\s*import\s*)(["'])([^"']+)\2/gm

export function buildStageContentUrl({
  swarmId,
  artifactId,
  asset,
  revision,
}: StageContentUrlParams): string {
  const search = new URLSearchParams({ swarmId, artifactId })
  if (asset !== undefined && asset.length > 0) {
    search.set('asset', asset)
  }
  if (revision !== undefined) {
    search.set('v', String(revision))
  }
  return `/api/agy-swarm/stage/content?${search.toString()}`
}

export function normalizeRelativeStageAssetRef(rawRef: string): string | null {
  const trimmed = rawRef.trim()
  if (trimmed.length === 0 || SCHEME_OR_SPECIAL_PREFIX.test(trimmed)) {
    return null
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || URL_SCHEME_PATTERN.test(trimmed)) {
    return null
  }
  const clean = trimmed.split(/[?#]/, 1)[0] ?? ''
  if (clean.length === 0) return null
  try {
    return normalizeStageRelativePath(clean)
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

export function toBase64DataUrl(buffer: ArrayBuffer, contentType: string): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length))
    binary += String.fromCharCode(...chunk)
  }
  const mime = contentType.trim().length > 0 ? contentType : 'application/octet-stream'
  return `data:${mime};base64,${btoa(binary)}`
}

function lookupAsset(
  assets: ReadonlyMap<string, ResolvedStageAsset>,
  raw: string | undefined,
): ResolvedStageAsset | undefined {
  if (raw === undefined) return undefined
  const norm = normalizeRelativeStageAssetRef(raw)
  return norm !== null ? assets.get(norm) : undefined
}

function escapeInlineTagText(source: string, tagName: 'style' | 'script'): string {
  const pattern = tagName === 'style' ? /<\/style/gi : /<\/script/gi
  return source.replace(pattern, `<\\/${tagName}`)
}

function rewriteCssUrls(cssText: string, assets: ReadonlyMap<string, ResolvedStageAsset>): string {
  return cssText.replace(CSS_URL_PATTERN, (full, q1?: string, q2?: string, q3?: string) => {
    const asset = lookupAsset(assets, q1 ?? q2 ?? q3)
    return asset !== undefined ? `url("${asset.dataUrl}")` : full
  })
}

function rewriteModuleImports(
  jsText: string,
  assets: ReadonlyMap<string, ResolvedStageAsset>,
): string {
  return jsText.replace(
    MODULE_IMPORT_PATTERN,
    (full, prefix: string, quote: string, spec: string) => {
      const asset = lookupAsset(assets, spec)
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
    (full, attrs: string, q1?: string, q2?: string, q3?: string) => {
      const raw = q1 ?? q2 ?? q3 ?? ''
      const asset = lookupAsset(assets, raw)
      if (asset === undefined) return full
      const isStylesheet =
        /\brel\s*=\s*['"]?stylesheet\b/i.test(attrs) || /\.css(?:[?#]|$)/i.test(raw)
      if (isStylesheet && asset.text !== undefined) {
        return `<style>${escapeInlineTagText(rewriteCssUrls(asset.text, assets), 'style')}</style>`
      }
      return full.replace(raw, asset.dataUrl)
    },
  )

  out = out.replace(
    SCRIPT_TAG_PATTERN,
    (full, before: string, q1?: string, q2?: string, q3?: string, after: string = '') => {
      const asset = lookupAsset(assets, q1 ?? q2 ?? q3)
      if (asset === undefined || asset.text === undefined) return full
      const attrs = `${before}${after}`.trim()
      const openTag = attrs.length > 0 ? `<script ${attrs}>` : '<script>'
      const body = /\btype\s*=\s*['"]?module\b/i.test(attrs)
        ? rewriteModuleImports(asset.text, assets)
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

  if (/<head\b[^>]*>/i.test(out)) {
    return out.replace(/<head\b[^>]*>/i, (headOpen) => `${headOpen}${SANDBOX_FETCH_BRIDGE_SCRIPT}`)
  }
  return `${SANDBOX_FETCH_BRIDGE_SCRIPT}${out}`
}
