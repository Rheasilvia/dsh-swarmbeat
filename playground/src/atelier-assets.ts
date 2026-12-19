import beforeAfter from './assets/atelier/before-after.svg?raw'
import boundsJson from './assets/atelier/bounds.json?raw'
import compareStageHtml from './assets/atelier/compare-stage.html?raw'
import heroPortrait from './assets/atelier/hero-portrait.svg?raw'
import jewelryMacroGold from './assets/atelier/jewelry-macro-gold.svg?raw'
import jewelryMacroSapphire from './assets/atelier/jewelry-macro-sapphire.svg?raw'
import metricsCsv from './assets/atelier/metrics.csv?raw'
import pipelineMmd from './assets/atelier/pipeline.mmd?raw'
import reportMd from './assets/atelier/report.md?raw'
import screenDesktop from './assets/atelier/screen-desktop.svg?raw'
import screenMobile from './assets/atelier/screen-mobile.svg?raw'
import turntableAtelier000 from './assets/atelier/turntable-atelier-000.svg?raw'
import turntableAtelier120 from './assets/atelier/turntable-atelier-120.svg?raw'
import turntableAtelier240 from './assets/atelier/turntable-atelier-240.svg?raw'
import turntableCollector000 from './assets/atelier/turntable-collector-000.svg?raw'
import turntableCollector090 from './assets/atelier/turntable-collector-090.svg?raw'
import turntableCollector180 from './assets/atelier/turntable-collector-180.svg?raw'
import turntableCollector270 from './assets/atelier/turntable-collector-270.svg?raw'
import turntableIter060 from './assets/atelier/turntable-iter-060.svg?raw'
import turntableIter180 from './assets/atelier/turntable-iter-180.svg?raw'
import turntableIter300 from './assets/atelier/turntable-iter-300.svg?raw'
import {
  hydrateCompareStageHtml,
  resolveAtelierManifest,
  type AtelierAssetKey,
  type AtelierMockAsset,
} from './atelier-manifest.ts'

export type { AtelierMockAsset }

const ATELIER_RAW_ASSETS: Readonly<Record<AtelierAssetKey, string>> = {
  beforeAfter,
  heroPortrait,
  jewelryMacroGold,
  jewelryMacroSapphire,
  screenDesktop,
  screenMobile,
  turntableCollector000,
  turntableCollector090,
  turntableCollector180,
  turntableCollector270,
  turntableAtelier000,
  turntableAtelier120,
  turntableAtelier240,
  turntableIter060,
  turntableIter180,
  turntableIter300,
  compareStageHtml,
  reportMd,
  metricsCsv,
  boundsJson,
  pipelineMmd,
}

export function resolveAtelierMockAsset(artifactId: string): AtelierMockAsset | null {
  const match = resolveAtelierManifest(artifactId)
  if (match === null) return null
  if (match.kind === 'inline') {
    return {
      status: match.status,
      contentType: match.contentType,
      body: match.body,
    }
  }
  const rawBody = ATELIER_RAW_ASSETS[match.assetKey]
  const body = match.embedCompareSvg
    ? hydrateCompareStageHtml(rawBody, ATELIER_RAW_ASSETS.beforeAfter)
    : rawBody
  return {
    status: match.status,
    contentType: match.contentType,
    body,
  }
}
