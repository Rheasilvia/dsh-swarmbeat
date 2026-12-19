export interface AtelierMockAsset {
  readonly status: number
  readonly contentType: string
  readonly body: string
}

export const ATELIER_ASSET_FILES = {
  beforeAfter: 'before-after.svg',
  heroPortrait: 'hero-portrait.svg',
  jewelryMacroGold: 'jewelry-macro-gold.svg',
  jewelryMacroSapphire: 'jewelry-macro-sapphire.svg',
  screenDesktop: 'screen-desktop.svg',
  screenMobile: 'screen-mobile.svg',
  turntableCollector000: 'turntable-collector-000.svg',
  turntableCollector090: 'turntable-collector-090.svg',
  turntableCollector180: 'turntable-collector-180.svg',
  turntableCollector270: 'turntable-collector-270.svg',
  turntableAtelier000: 'turntable-atelier-000.svg',
  turntableAtelier120: 'turntable-atelier-120.svg',
  turntableAtelier240: 'turntable-atelier-240.svg',
  turntableIter060: 'turntable-iter-060.svg',
  turntableIter180: 'turntable-iter-180.svg',
  turntableIter300: 'turntable-iter-300.svg',
  compareStageHtml: 'compare-stage.html',
  reportMd: 'report.md',
  metricsCsv: 'metrics.csv',
  boundsJson: 'bounds.json',
  pipelineMmd: 'pipeline.mmd',
} as const satisfies Readonly<Record<string, string>>

export type AtelierAssetKey = keyof typeof ATELIER_ASSET_FILES

export type AtelierManifestMatch =
  | {
      readonly kind: 'inline'
      readonly status: number
      readonly contentType: string
      readonly body: string
    }
  | {
      readonly kind: 'file'
      readonly status: 200
      readonly contentType: string
      readonly assetKey: AtelierAssetKey
      readonly embedCompareSvg?: true
    }

const COLLECTOR_TURNTABLE_KEYS: readonly AtelierAssetKey[] = [
  'turntableCollector000',
  'turntableCollector090',
  'turntableCollector180',
  'turntableCollector270',
]

const ATELIER_TURNTABLE_KEYS: readonly AtelierAssetKey[] = [
  'turntableAtelier000',
  'turntableAtelier120',
  'turntableAtelier240',
]

const ITER_TURNTABLE_KEYS: readonly AtelierAssetKey[] = [
  'turntableIter060',
  'turntableIter180',
  'turntableIter300',
]

const STAGE_SCREEN_MOBILE_INDICES = new Set([6, 7, 8])

const SVG_CONTENT_TYPE = 'image/svg+xml; charset=utf-8'

function parseNonNegativeInt(raw: string): number | null {
  if (!/^\d+$/u.test(raw)) return null
  const value = Number(raw)
  return Number.isInteger(value) && value >= 0 ? value : null
}

function fileMatch(
  assetKey: AtelierAssetKey,
  contentType: string,
  embedCompareSvg = false,
): AtelierManifestMatch {
  return {
    kind: 'file',
    status: 200,
    contentType,
    assetKey,
    ...(embedCompareSvg ? { embedCompareSvg: true as const } : {}),
  }
}

export function hydrateCompareStageHtml(htmlTemplate: string, beforeAfterSvg: string): string {
  const dataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(beforeAfterSvg)}`
  return htmlTemplate.replaceAll('{{COMPARE_SVG_DATA_URI}}', dataUri)
}

export function resolveAtelierManifest(artifactId: string): AtelierManifestMatch | null {
  if (!artifactId.startsWith('atelier-')) return null
  if (artifactId === 'atelier-draft-missing') {
    return {
      kind: 'inline',
      status: 404,
      contentType: 'text/plain; charset=utf-8',
      body: 'File missing',
    }
  }
  if (artifactId === 'atelier-col-released') {
    return {
      kind: 'inline',
      status: 410,
      contentType: 'text/plain; charset=utf-8',
      body: 'Workspace released',
    }
  }
  if (artifactId === 'atelier-before-after') {
    return fileMatch('beforeAfter', SVG_CONTENT_TYPE)
  }
  if (artifactId === 'atelier-hero') {
    return fileMatch('heroPortrait', SVG_CONTENT_TYPE)
  }
  if (artifactId === 'atelier-macro') {
    return fileMatch('jewelryMacroGold', SVG_CONTENT_TYPE)
  }
  if (artifactId === 'atelier-stage-html') {
    return fileMatch('compareStageHtml', 'text/html; charset=utf-8', true)
  }
  if (artifactId === 'atelier-glb') {
    return {
      kind: 'inline',
      status: 200,
      contentType: 'application/octet-stream',
      body: '',
    }
  }
  if (artifactId.startsWith('atelier-scr-')) {
    const idx = parseNonNegativeInt(artifactId.slice('atelier-scr-'.length))
    const key: AtelierAssetKey =
      idx !== null && STAGE_SCREEN_MOBILE_INDICES.has(idx) ? 'screenMobile' : 'screenDesktop'
    return fileMatch(key, SVG_CONTENT_TYPE)
  }
  if (artifactId.startsWith('atelier-col-prev-')) {
    const idx = parseNonNegativeInt(artifactId.slice('atelier-col-prev-'.length)) ?? 0
    const key: AtelierAssetKey =
      idx === 8
        ? 'jewelryMacroSapphire'
        : (COLLECTOR_TURNTABLE_KEYS[idx % COLLECTOR_TURNTABLE_KEYS.length] ??
          'turntableCollector000')
    return fileMatch(key, SVG_CONTENT_TYPE)
  }
  const turntableMatch = /^atelier-tr-(col|atl|it7)-(\d+)$/u.exec(artifactId)
  if (turntableMatch !== null) {
    const toneKey = turntableMatch[1]
    const idx = parseNonNegativeInt(turntableMatch[2] ?? '') ?? 0
    const keys =
      toneKey === 'atl'
        ? ATELIER_TURNTABLE_KEYS
        : toneKey === 'it7'
          ? ITER_TURNTABLE_KEYS
          : COLLECTOR_TURNTABLE_KEYS
    const key = keys[idx % keys.length] ?? 'turntableCollector000'
    return fileMatch(key, SVG_CONTENT_TYPE)
  }
  if (
    artifactId === 'atelier-doc-0' ||
    artifactId === 'atelier-doc-1' ||
    artifactId === 'atelier-doc-2'
  ) {
    return fileMatch('reportMd', 'text/markdown; charset=utf-8')
  }
  if (artifactId === 'atelier-doc-3') {
    return fileMatch('metricsCsv', 'text/csv; charset=utf-8')
  }
  if (artifactId === 'atelier-doc-4' || artifactId === 'atelier-doc-11') {
    return fileMatch('boundsJson', 'application/json; charset=utf-8')
  }
  if (artifactId === 'atelier-doc-5') {
    return fileMatch('pipelineMmd', 'text/plain; charset=utf-8')
  }
  if (artifactId === 'atelier-doc-10') {
    return fileMatch('jewelryMacroSapphire', SVG_CONTENT_TYPE)
  }
  return {
    kind: 'inline',
    status: 200,
    contentType: 'text/plain; charset=utf-8',
    body: artifactId,
  }
}
