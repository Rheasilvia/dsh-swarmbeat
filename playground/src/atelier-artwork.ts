export interface AtelierMockAsset {
  readonly status: number
  readonly contentType: string
  readonly body: string
}

export type AtelierTone = 'collector' | 'atelier' | 'iter'

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function renderTurntableSvg(angleDeg: number, label: string, tone: AtelierTone): string {
  const rad = (angleDeg * Math.PI) / 180
  const sway = Math.sin(rad) * 18
  const ribbonShift = Math.cos(rad) * 26
  const ribbonWidth = 34 + Math.abs(Math.sin(rad)) * 22
  const bgTop = tone === 'atelier' ? '#131d33' : tone === 'iter' ? '#182132' : '#0f1729'
  const bgBottom = tone === 'atelier' ? '#1e2c4a' : tone === 'iter' ? '#243044' : '#18243d'
  const accent = tone === 'atelier' ? '#9fd3ff' : tone === 'iter' ? '#c8a96e' : '#e6c57a'
  const bowScale = 0.65 + 0.35 * Math.abs(Math.cos(rad))
  const safeLabel = escapeXml(label)
  const angleText = `${String(angleDeg)}°`

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="640" height="400">
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${bgTop}"/><stop offset="100%" stop-color="${bgBottom}"/></linearGradient>
<radialGradient id="spot" cx="50%" cy="38%" r="52%"><stop offset="0%" stop-color="${accent}" stop-opacity="0.3"/><stop offset="65%" stop-color="#4e79c7" stop-opacity="0.09"/><stop offset="100%" stop-color="#0a0e18" stop-opacity="0"/></radialGradient>
<linearGradient id="gown" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#2c4e8a"/><stop offset="55%" stop-color="#17284a"/><stop offset="100%" stop-color="#0c1528"/></linearGradient>
<linearGradient id="gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#f7e2a8"/><stop offset="50%" stop-color="#c89e4c"/><stop offset="100%" stop-color="#7c5b22"/></linearGradient>
<linearGradient id="ribbon" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#bfe7ff"/><stop offset="100%" stop-color="#4c9bd6"/></linearGradient>
</defs>
<rect width="320" height="200" fill="url(#bg)"/>
<ellipse cx="160" cy="86" rx="134" ry="88" fill="url(#spot)"/>
<ellipse cx="160" cy="174" rx="76" ry="11" fill="#070b14" opacity="0.72"/>
<ellipse cx="160" cy="172" rx="58" ry="8" fill="#1e2d4a" stroke="${accent}" stroke-opacity="0.48" stroke-width="1.2"/>
<g transform="translate(${(160 + sway * 0.25).toFixed(1)} 0)">
<path d="M${(-ribbonShift * 0.6).toFixed(1)} 90 Q${(ribbonShift * 0.9 - ribbonWidth * 0.6).toFixed(1)} 136 ${(ribbonShift * 0.45 - 26).toFixed(1)} 164 L${(ribbonShift * 0.45 - 8).toFixed(1)} 160 Q${(ribbonShift * 0.7 - 16).toFixed(1)} 132 0 94 Z" fill="url(#ribbon)" opacity="0.86"/>
<path d="M${(ribbonShift * 0.6).toFixed(1)} 90 Q${(ribbonShift * 1.1 + ribbonWidth * 0.5).toFixed(1)} 138 ${(ribbonShift * 0.65 + 28).toFixed(1)} 165 L${(ribbonShift * 0.65 + 10).toFixed(1)} 158 Q${(ribbonShift * 0.8 + 14).toFixed(1)} 132 0 94 Z" fill="url(#ribbon)" opacity="0.74"/>
<path d="M-24 166 L-18 82 L18 82 L26 166 Q0 174 -24 166 Z" fill="url(#gown)" stroke="#7ca2dc" stroke-opacity="0.38" stroke-width="1"/>
<path d="M-20 124 Q0 132 21 124 L26 164 Q0 172 -24 164 Z" fill="#12213d" stroke="url(#gold)" stroke-width="1"/>
<path d="M-12 76 L12 76 L16 96 L0 103 L-16 96 Z" fill="#dce8f8"/>
<circle cx="0" cy="56" r="16" fill="#d9e8ff"/>
<path d="M-16 54 Q-18 32 0 30 Q18 32 16 54 Q10 42 0 43 Q-10 42 -16 54 Z" fill="#9cc6f2"/>
<path d="M-12 37 L-7 24 L0 33 L7 24 L12 37 Z" fill="url(#gold)"/>
<circle cx="0" cy="88" r="4.5" fill="#4f9eff" stroke="url(#gold)" stroke-width="1.3"/>
<g transform="translate(${(ribbonShift * 0.35).toFixed(1)} 96) scale(${bowScale.toFixed(2)} 1)">
<path d="M0 0 C-22 -14 -30 4 -10 10 Z" fill="url(#ribbon)" stroke="url(#gold)" stroke-width="0.9"/>
<path d="M0 0 C22 -14 30 4 10 10 Z" fill="url(#ribbon)" stroke="url(#gold)" stroke-width="0.9"/>
<circle cx="0" cy="3" r="4.2" fill="#3a7de0" stroke="url(#gold)" stroke-width="1.2"/>
</g>
</g>
<rect x="12" y="12" width="46" height="20" rx="10" fill="#0b1120" fill-opacity="0.72" stroke="#ffffff" stroke-opacity="0.16"/>
<text x="35" y="25.5" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="10.5" fill="#e5edf9" text-anchor="middle">${angleText}</text>
<text x="16" y="188" font-family="system-ui,-apple-system,sans-serif" font-size="10" fill="#c7d4ea" opacity="0.88">${safeLabel}</text>
</svg>`
}

function renderCompareSvg(label: string): string {
  const safeLabel = escapeXml(label)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="640" height="400">
<defs>
<linearGradient id="leftBg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#1b2230"/><stop offset="100%" stop-color="#283142"/></linearGradient>
<linearGradient id="rightBg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#0f172b"/><stop offset="100%" stop-color="#1d2f52"/></linearGradient>
<radialGradient id="warmGlow" cx="72%" cy="42%" r="48%"><stop offset="0%" stop-color="#f2cd7c" stop-opacity="0.34"/><stop offset="100%" stop-color="#152442" stop-opacity="0"/></radialGradient>
<linearGradient id="goldR" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#fbeab6"/><stop offset="55%" stop-color="#cda24c"/><stop offset="100%" stop-color="#866022"/></linearGradient>
<clipPath id="leftHalf"><rect x="0" y="0" width="160" height="200"/></clipPath>
<clipPath id="rightHalf"><rect x="160" y="0" width="160" height="200"/></clipPath>
</defs>
<rect width="160" height="200" fill="url(#leftBg)"/>
<rect x="160" width="160" height="200" fill="url(#rightBg)"/>
<rect x="160" width="160" height="200" fill="url(#warmGlow)"/>
<g clip-path="url(#leftHalf)" opacity="0.92">
<ellipse cx="160" cy="172" rx="64" ry="9" fill="#141923"/>
<path d="M132 166 L140 82 L180 82 L188 166 Z" fill="#5c687d" stroke="#8f9cb3" stroke-width="1" stroke-dasharray="3 2"/>
<path d="M142 94 L118 112 L132 126" fill="#6f7c92" opacity="0.8"/>
<circle cx="160" cy="56" r="16" fill="#9aa7bd"/>
<path d="M144 54 Q146 32 160 30 Q174 32 176 54 Z" fill="#77849c"/>
<rect x="12" y="12" width="54" height="19" rx="9.5" fill="#0d121d" fill-opacity="0.72"/>
<text x="39" y="25" font-family="system-ui,sans-serif" font-size="9.5" font-weight="600" fill="#cbd5e1" text-anchor="middle">BEFORE</text>
</g>
<g clip-path="url(#rightHalf)">
<ellipse cx="160" cy="172" rx="64" ry="9" fill="#070c17"/>
<ellipse cx="160" cy="170" rx="54" ry="7" fill="#1f3154" stroke="url(#goldR)" stroke-width="1.3"/>
<path d="M160 92 Q196 126 196 164 L176 160 Q178 130 160 96 Z" fill="#7ec9ff"/>
<path d="M132 166 L140 82 L180 82 L188 166 Z" fill="#1b3466" stroke="url(#goldR)" stroke-width="1.2"/>
<circle cx="160" cy="56" r="16" fill="#e6f0ff"/>
<path d="M144 54 Q146 30 160 28 Q174 30 176 54 Z" fill="#9fd0ff"/>
<path d="M148 36 L154 22 L160 31 L166 22 L172 36 Z" fill="url(#goldR)"/>
<circle cx="160" cy="88" r="5" fill="#4f9eff" stroke="url(#goldR)" stroke-width="1.5"/>
<rect x="258" y="12" width="50" height="19" rx="9.5" fill="#0e1a33" fill-opacity="0.82" stroke="url(#goldR)" stroke-opacity="0.6"/>
<text x="283" y="25" font-family="system-ui,sans-serif" font-size="9.5" font-weight="700" fill="#f7dfa0" text-anchor="middle">AFTER</text>
</g>
<line x1="160" y1="0" x2="160" y2="200" stroke="#f6e0a2" stroke-width="1.6"/>
<circle cx="160" cy="100" r="12" fill="#10182a" stroke="#f6e0a2" stroke-width="1.5"/>
<path d="M156 96 L152 100 L156 104 M164 96 L168 100 L164 104" fill="none" stroke="#f6e0a2" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
<rect x="10" y="172" width="136" height="18" rx="4" fill="#0a0e18" fill-opacity="0.58"/>
<text x="16" y="184.5" font-family="system-ui,sans-serif" font-size="9.5" fill="#e2e8f0">${safeLabel}</text>
</svg>`
}

function renderMacroSvg(label: string, hue: 'sapphire' | 'gold'): string {
  const safeLabel = escapeXml(label)
  const gemA = hue === 'gold' ? '#ffeab0' : '#79cbff'
  const gemB = hue === 'gold' ? '#c9932f' : '#2563eb'
  const gemC = hue === 'gold' ? '#704b12' : '#0f2862'
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="640" height="400">
<defs>
<radialGradient id="mbg" cx="50%" cy="48%" r="60%"><stop offset="0%" stop-color="#243456"/><stop offset="100%" stop-color="#0b1120"/></radialGradient>
<linearGradient id="rim" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#fff0c1"/><stop offset="48%" stop-color="#d2a246"/><stop offset="100%" stop-color="#75521d"/></linearGradient>
<linearGradient id="gem" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${gemA}"/><stop offset="52%" stop-color="${gemB}"/><stop offset="100%" stop-color="${gemC}"/></linearGradient>
</defs>
<rect width="320" height="200" fill="url(#mbg)"/>
<circle cx="160" cy="94" r="64" fill="none" stroke="url(#rim)" stroke-width="5"/>
<circle cx="160" cy="94" r="54" fill="none" stroke="url(#rim)" stroke-width="1.5" stroke-dasharray="4 4"/>
<polygon points="160,36 206,66 206,122 160,152 114,122 114,66" fill="url(#gem)" stroke="url(#rim)" stroke-width="2.2"/>
<polygon points="160,54 188,74 188,114 160,134 132,114 132,74" fill="${gemA}" opacity="0.34"/>
<path d="M160 36 L160 54 M206 66 L188 74 M206 122 L188 114 M160 152 L160 134 M114 122 L132 114 M114 66 L132 74" stroke="#ffffff" stroke-opacity="0.45" stroke-width="1"/>
<path d="M104 94 Q124 72 134 94 Q124 116 104 94 Z M216 94 Q196 72 186 94 Q196 116 216 94 Z" fill="none" stroke="url(#rim)" stroke-width="3"/>
<circle cx="144" cy="70" r="3.2" fill="#ffffff" opacity="0.92"/>
<circle cx="176" cy="116" r="2.1" fill="#ffffff" opacity="0.65"/>
<text x="16" y="186" font-family="system-ui,sans-serif" font-size="10" fill="#cbd8f0">${safeLabel}</text>
</svg>`
}

function renderUiScreenSvg(label: string, mobile: boolean): string {
  const safeLabel = escapeXml(label)
  const frameX = mobile ? 112 : 24
  const frameW = mobile ? 96 : 272
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="640" height="400">
<rect width="320" height="200" fill="#111827"/>
<rect x="${String(frameX)}" y="16" width="${String(frameW)}" height="156" rx="8" fill="#192338" stroke="#ffffff" stroke-opacity="0.16"/>
<rect x="${String(frameX + 8)}" y="24" width="${String(frameW - 16)}" height="14" rx="4" fill="#0f172a"/>
<rect x="${String(frameX + 8)}" y="46" width="${String(frameW - 16)}" height="88" rx="5" fill="#233457"/>
<ellipse cx="160" cy="118" rx="${mobile ? '24' : '46'}" ry="6" fill="#0d1424"/>
<path d="M148 114 L154 64 L166 64 L172 114 Z" fill="#60a5fa" opacity="0.85"/>
<rect x="${String(frameX + 8)}" y="142" width="${String(Math.round((frameW - 22) * 0.6))}" height="18" rx="4" fill="#334155"/>
<rect x="${String(frameX + 14 + Math.round((frameW - 22) * 0.6))}" y="142" width="${String(Math.round((frameW - 22) * 0.4))}" height="18" rx="4" fill="#4d6bfe"/>
<text x="16" y="188" font-family="system-ui,sans-serif" font-size="10" fill="#9fb0c9">${safeLabel}</text>
</svg>`
}

function renderCompareStageHtml(): string {
  const compareSvg = renderCompareSvg('Collector Edition · r12')
  return [
    '<!doctype html>',
    '<html><head><meta charset="utf-8">',
    '<style>',
    'body{margin:0;height:100vh;display:flex;flex-direction:column;background:#0c1220;color:#e5edf9;font-family:system-ui,-apple-system,sans-serif;overflow:hidden}',
    '.bar{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid rgba(255,255,255,.1);background:#11192c;font-size:12px}',
    '.pill{padding:2px 8px;border-radius:999px;background:rgba(110,168,254,.18);color:#9fd3ff;font-size:11px}',
    '.stage{flex:1;display:flex;align-items:center;justify-content:center;padding:16px;min-height:0}',
    '.stage svg{max-width:100%;max-height:100%;border-radius:10px;outline:1px solid rgba(255,255,255,.14)}',
    '.foot{display:flex;gap:8px;justify-content:center;padding:10px;border-top:1px solid rgba(255,255,255,.08);background:#0f1626}',
    '.tab{padding:5px 12px;border-radius:6px;font-size:11px;background:#1a2640;color:#cbd5e1;border:1px solid rgba(255,255,255,.1)}',
    '.tab.on{background:#233963;border-color:#6ea8fe;color:#f8fafc}',
    '</style></head><body>',
    '<div class="bar"><strong>Aurelia · Interactive Compare Stage</strong><span class="pill">Offline r12</span></div>',
    `<div class="stage">${compareSvg}</div>`,
    '<div class="foot"><span class="tab on">Compare Split</span><span class="tab">Orbit 360°</span><span class="tab">Atelier Light</span></div>',
    '</body></html>',
  ].join('')
}

const STAGE_SCREEN_LABELS = [
  'desktop-compare.png',
  'desktop-after.png',
  'desktop-orbit.png',
  'desktop-back.png',
  'desktop-compat.png',
  'desktop-reduced-motion.png',
  'mobile-compare.png',
  'mobile-after.png',
  'mobile-320-compare.png',
  'error-state.png',
  'error-poster.png',
  'fallback-poster.jpg',
] as const

const COLLECTOR_PREVIEW_NAMES = [
  'hero.png',
  'front.png',
  'rear.png',
  'side.png',
  'back_detail.png',
  'crown_detail.png',
  'cuff.png',
  'portrait.png',
  'gem_macro.png',
  'contact_sheet.png',
] as const

const ATELIER_REPORT_MD = `# Atelier Studio Delivery Report

| Deliverable | Folder | Revision | Status |
| --- | --- | --- | --- |
| \`before_after.png\` | \`studio/previews/collector\` | r5 | Delivered |
| \`hero_portrait.png\` | \`studio/previews/collector\` | r3 | Delivered |
| \`jewelry_macro.png\` | \`studio/previews/collector\` | r2 | Refreshed (explicit) |
| \`CollectorStage.html\` | \`studio/exports\` | r12 | Delivered |
| \`Atelier.glb\` | \`studio/exports\` | r14 | Refreshed (explicit) |
| \`DraftShowcase.html\` | \`studio/exports\` | r1 | Missing on disk |
`

const ATELIER_METRICS_CSV = [
  'pass,triangles,draw_calls,frame_ms',
  'collector_hero,142800,18,6.4',
  'atelier_bow_r14,158240,21,7.1',
  'gem_macro_bevel,64120,9,3.2',
  'stage_mobile_320,98400,14,5.8',
].join('\n')

const ATELIER_BOUNDS_JSON = JSON.stringify(
  {
    edition: 'atelier-r14',
    units: 'meters',
    bounds: { min: [-0.24, 0, -0.22], max: [0.24, 0.36, 0.25] },
    verifiedTurntableAngles: 48,
    explicitDeliverables: 6,
  },
  null,
  2,
)

const ATELIER_PIPELINE_MMD = [
  'flowchart LR',
  '  A[Sculpt Bow] --> B[Turntable 48]',
  '  B --> C[Compare Stage]',
  '  C --> D[Verifier Signoff]',
].join('\n')

export function resolveAtelierMockAsset(artifactId: string): AtelierMockAsset | null {
  if (!artifactId.startsWith('atelier-')) return null
  if (artifactId === 'atelier-draft-missing') {
    return { status: 404, contentType: 'text/plain; charset=utf-8', body: 'File missing' }
  }
  if (artifactId === 'atelier-col-released') {
    return { status: 410, contentType: 'text/plain; charset=utf-8', body: 'Workspace released' }
  }
  if (artifactId === 'atelier-before-after') {
    return {
      status: 200,
      contentType: 'image/svg+xml; charset=utf-8',
      body: renderCompareSvg('Before / After Split'),
    }
  }
  if (artifactId === 'atelier-hero') {
    return {
      status: 200,
      contentType: 'image/svg+xml; charset=utf-8',
      body: renderTurntableSvg(0, 'hero_portrait.png', 'atelier'),
    }
  }
  if (artifactId === 'atelier-macro') {
    return {
      status: 200,
      contentType: 'image/svg+xml; charset=utf-8',
      body: renderMacroSvg('Sapphire Bevel · r2', 'gold'),
    }
  }
  if (artifactId === 'atelier-stage-html') {
    return { status: 200, contentType: 'text/html; charset=utf-8', body: renderCompareStageHtml() }
  }
  if (artifactId === 'atelier-glb') {
    return { status: 200, contentType: 'application/octet-stream', body: '' }
  }
  if (artifactId.startsWith('atelier-scr-')) {
    const idx = Number(artifactId.slice('atelier-scr-'.length))
    const label = STAGE_SCREEN_LABELS[idx] ?? `stage-${String(idx)}.png`
    return {
      status: 200,
      contentType: 'image/svg+xml; charset=utf-8',
      body: renderUiScreenSvg(label, label.startsWith('mobile')),
    }
  }
  if (artifactId.startsWith('atelier-col-prev-')) {
    const idx = Number(artifactId.slice('atelier-col-prev-'.length))
    const name = COLLECTOR_PREVIEW_NAMES[idx] ?? `preview-${String(idx)}.png`
    const svg = name.includes('gem')
      ? renderMacroSvg(name, 'sapphire')
      : renderTurntableSvg((idx * 35) % 360, name, 'collector')
    return { status: 200, contentType: 'image/svg+xml; charset=utf-8', body: svg }
  }
  const turntableMatch = /^atelier-tr-(col|atl|it7)-(\d+)$/u.exec(artifactId)
  if (turntableMatch !== null) {
    const toneKey = turntableMatch[1]
    const idx = Number(turntableMatch[2])
    const angle = (idx * 20) % 360
    const tone: AtelierTone =
      toneKey === 'atl' ? 'atelier' : toneKey === 'it7' ? 'iter' : 'collector'
    const prefix = tone === 'iter' ? 'iter7' : 'Figure'
    const label = `${prefix}_${String(angle).padStart(3, '0')}.png`
    return {
      status: 200,
      contentType: 'image/svg+xml; charset=utf-8',
      body: renderTurntableSvg(angle, label, tone),
    }
  }
  if (
    artifactId === 'atelier-doc-0' ||
    artifactId === 'atelier-doc-1' ||
    artifactId === 'atelier-doc-2'
  ) {
    return { status: 200, contentType: 'text/markdown; charset=utf-8', body: ATELIER_REPORT_MD }
  }
  if (artifactId === 'atelier-doc-3') {
    return { status: 200, contentType: 'text/csv; charset=utf-8', body: ATELIER_METRICS_CSV }
  }
  if (artifactId === 'atelier-doc-4' || artifactId === 'atelier-doc-11') {
    return {
      status: 200,
      contentType: 'application/json; charset=utf-8',
      body: ATELIER_BOUNDS_JSON,
    }
  }
  if (artifactId === 'atelier-doc-5') {
    return { status: 200, contentType: 'text/plain; charset=utf-8', body: ATELIER_PIPELINE_MMD }
  }
  if (artifactId === 'atelier-doc-10') {
    return {
      status: 200,
      contentType: 'image/svg+xml; charset=utf-8',
      body: renderMacroSvg('turnaround_diagram.svg', 'sapphire'),
    }
  }
  return { status: 200, contentType: 'text/plain; charset=utf-8', body: artifactId }
}
