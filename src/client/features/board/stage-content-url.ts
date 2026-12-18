import { normalizeStageRelativePath } from '@shared'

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

const SANDBOX_FETCH_BRIDGE_SCRIPT =
  '<script>(function(){' +
  'var f=fetch.bind(window),q=new Map(),n=0;' +
  "addEventListener('message',function(e){" +
  "var d=e.data,p=d&&d.type==='swarm-stage-fetch-result'&&q.get(d.id);" +
  'if(!p)return;q.delete(d.id);' +
  'if(d.error){p.reject(new TypeError(d.error));return;}' +
  "p.resolve(new Response(d.buffer,{status:d.status,statusText:d.statusText||'',headers:d.contentType?{'Content-Type':d.contentType}:{}}));" +
  '});' +
  "function r(u){return !!u&&u[0]!=='/'&&u[0]!=='\\\\'&&u[0]!=='#'&&!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(u);}" +
  'window.fetch=function(i,o){' +
  "var u=typeof i==='string'?i:i instanceof URL?i.href:i&&typeof i.url==='string'?i.url:'';" +
  'if(!r(u))return f(i,o);' +
  "var m=((o&&o.method)||(i&&i.method)||'GET').toUpperCase();" +
  "if(m!=='GET'&&m!=='HEAD')return Promise.resolve(new Response(null,{status:405}));" +
  'var id=++n;return new Promise(function(res,rej){' +
  "q.set(id,{resolve:res,reject:rej});parent.postMessage({type:'swarm-stage-fetch',id:id,asset:u,method:m},'*');" +
  '});};})();<\\/script>'.replace('<\\/script>', '</script>')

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

export function buildModel3dViewerSrcDoc(): string {
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    '<style>html,body,#c{margin:0;width:100%;height:100%;overflow:hidden;background:#0f141f;display:block}</style>' +
    '<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/"}}</script>' +
    SANDBOX_FETCH_BRIDGE_SCRIPT +
    '</head><body><canvas id="c"></canvas><script type="module">' +
    "var off=function(r){parent.postMessage({type:'swarm-stage-3d-offline',reason:String(r||'')},'*');};" +
    "try{var[T,{GLTFLoader:G},{OrbitControls:O}]=await Promise.all([import('three'),import('three/addons/loaders/GLTFLoader.js'),import('three/addons/controls/OrbitControls.js')]);" +
    "var c=document.getElementById('c'),R=new T.WebGLRenderer({canvas:c,antialias:true,alpha:true}),S=new T.Scene(),C=new T.PerspectiveCamera(45,1,0.01,1e3),K=new O(C,c);" +
    'R.setPixelRatio(Math.min(devicePixelRatio||1,2));C.position.set(2,1.6,2.8);S.add(new T.AmbientLight(0xffffff,1.1));' +
    'var d=new T.DirectionalLight(0xffffff,1.8);d.position.set(4,6,4);S.add(d);K.enableDamping=true;' +
    'var rz=function(){var w=innerWidth||300,h=innerHeight||200;R.setSize(w,h,false);C.aspect=w/Math.max(1,h);C.updateProjectionMatrix();};' +
    "rz();addEventListener('resize',rz);addEventListener('message',function(e){var m=e.data;if(!m||m.type!=='swarm-stage-3d-data')return;" +
    'new G().parse(m.isGltf?new TextDecoder().decode(m.buffer):m.buffer,"",function(g){var r=g.scene||(g.scenes&&g.scenes[0]);if(!r)return;S.add(r);var b=new T.Box3().setFromObject(r),z=b.getSize(new T.Vector3()).length()||2,ct=b.getCenter(new T.Vector3());' +
    'K.target.copy(ct);C.position.copy(ct).add(new T.Vector3(z,z*0.7,z));K.update();},off);});' +
    '(function loop(){requestAnimationFrame(loop);K.update();R.render(S,C);})();' +
    "parent.postMessage({type:'swarm-stage-3d-ready'},'*');" +
    '}catch(e){off(e);}' +
    '</script></body></html>'
  )
}
