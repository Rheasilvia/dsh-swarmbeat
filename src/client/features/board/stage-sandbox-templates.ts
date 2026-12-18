export type Model3dFormat = 'glb' | 'gltf' | 'obj' | 'stl'

export interface Model3dViewerLabels {
  readonly hint: string
  readonly controlsLabel: string
  readonly reset: string
  readonly rotate: string
  readonly wireframe: string
  readonly grid: string
  readonly toggleBg: string
  readonly toggleAnim: string
}

export interface Model3dViewerOptions {
  readonly format?: Model3dFormat | undefined
  readonly labels?: Partial<Model3dViewerLabels> | undefined
}

export interface MermaidViewerOptions {
  readonly theme?: 'light' | 'dark' | undefined
}

const DEFAULT_MODEL3D_LABELS: Model3dViewerLabels = {
  hint: 'Drag · Scroll · Right-drag',
  controlsLabel: '3D controls',
  reset: 'Reset',
  rotate: 'Rotate',
  wireframe: 'Wireframe',
  grid: 'Grid',
  toggleBg: 'Background',
  toggleAnim: 'Animation',
}

const VIEWER_CSP =
  "default-src 'none'; script-src 'unsafe-inline' https://cdn.jsdelivr.net; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; form-action 'none'"

const HTML_SANDBOX_CSP_META =
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com https://esm.sh; style-src 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com https://fonts.googleapis.com; img-src data: blob: https:; font-src data: blob: https://fonts.gstatic.com https://cdn.jsdelivr.net; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'\">"

const HEAD_SCAN_PATTERN =
  /(<!--[\s\S]*?-->)|(<script\b[^>]*>[\s\S]*?<\/script>)|(<style\b[^>]*>[\s\S]*?<\/style>)|(<head\b[^>]*>)|(<!doctype\b[^>]*>)/gi

const SCRIPT_CLOSE_TAG = '<' + '/script>'

export function hasStageMessageType(data: unknown, expected: string): boolean {
  return typeof data === 'object' && data !== null && 'type' in data && data.type === expected
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function viewerHead(extraCss: string, extraHead = ''): string {
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${VIEWER_CSP}">` +
    `<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;font-family:system-ui,sans-serif}${extraCss}</style>` +
    `${extraHead}</head>`
  )
}

function viewerBootstrapScript(kind: '3d' | 'mermaid'): string {
  return (
    `const Q='swarm-stage-${kind}-',P=(t,x)=>parent.postMessage(x?{type:t,...x}:{type:t},'*'),` +
    `off=r=>P(Q+'offline',{reason:String(r||'')}),fail=r=>P(Q+'error',{reason:String(r||'')}),` +
    `on=(t,e,f,o)=>t.addEventListener(e,f,o),` +
    `wt=p=>Promise.race([p,new Promise((_,j)=>setTimeout(()=>j(Error('CDN load timeout')),12000))]);` +
    `on(window,'keydown',v=>{if(v.key==='Escape'&&!v.defaultPrevented&&!v.isComposing&&!v.ctrlKey&&!v.metaKey&&!v.altKey){v.preventDefault();P('swarm-stage-escape');}});`
  )
}

export const SANDBOX_FETCH_BRIDGE_SCRIPT =
  '<script>(()=>{let f=fetch.bind(window),R=window.Request,w=new WeakMap(),q=new Map(),n=0,' +
  "r=u=>!!u&&u[0]!=='/'&&u[0]!=='\\\\'&&u[0]!=='#'&&!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(u);" +
  "if(R){window.Request=new Proxy(R,{construct(T,a,N){let x=a[0],k=typeof x==='string'?r(x)?x:'':x&&typeof x==='object'&&w.get(x)||'',v;" +
  "try{v=Reflect.construct(T,a,N);}catch(e){if(!k)throw e;v=Reflect.construct(T,['https://stage.invalid/'+k,...a.slice(1)],N);}" +
  'if(k)w.set(v,k);return v;}});}' +
  "addEventListener('message',e=>{if(e.source!==parent)return;let d=e.data,p=d&&d.type==='swarm-stage-fetch-result'&&q.get(d.id);" +
  'if(!p)return;q.delete(d.id);clearTimeout(p.t);if(d.error){p.j(TypeError(d.error));return;}' +
  'let b=d.status===204||d.status===205||d.status===304;' +
  "p.r(new Response(b?null:d.buffer,{status:d.status,statusText:d.statusText||'',headers:d.contentType?{'Content-Type':d.contentType}:{}}));});" +
  'window.fetch=(i,o)=>{' +
  "let u=(i&&typeof i==='object'&&w.get(i))||(typeof i==='string'?i:i instanceof URL?i.href:i&&typeof i.url==='string'?i.url:'');" +
  "if(!r(u))return f(i,o);let m=((o&&o.method)||(i&&i.method)||'GET').toUpperCase();" +
  "if(m!=='GET'&&m!=='HEAD')return Promise.resolve(new Response(null,{status:405}));" +
  'let id=++n;return new Promise((res,rej)=>{' +
  "let t=setTimeout(()=>{if(q.delete(id))rej(TypeError('Fetch timeout'));},15000);" +
  "q.set(id,{r:res,j:rej,t});parent.postMessage({type:'swarm-stage-fetch',id,asset:u,method:m},'*');});};})();" +
  SCRIPT_CLOSE_TAG

export function injectSandboxedHtmlPrelude(html: string): string {
  const prelude = `${HTML_SANDBOX_CSP_META}${SANDBOX_FETCH_BRIDGE_SCRIPT}`
  let headInsertAt: number | null = null
  let doctypeInsertAt: number | null = null
  HEAD_SCAN_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null = HEAD_SCAN_PATTERN.exec(html)
  while (match !== null) {
    if (match[4] !== undefined) {
      headInsertAt = match.index + match[4].length
      break
    }
    if (match[5] !== undefined && doctypeInsertAt === null) {
      doctypeInsertAt = match.index + match[5].length
    }
    match = HEAD_SCAN_PATTERN.exec(html)
  }
  const insertAt = headInsertAt ?? doctypeInsertAt
  return insertAt !== null
    ? `${html.slice(0, insertAt)}${prelude}${html.slice(insertAt)}`
    : `${prelude}${html}`
}

export async function readBoundedStreamBytes(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  truncateOnCap: boolean,
): Promise<{ readonly bytes: Uint8Array; readonly capped: boolean }> {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let readBytes = 0
  let capped = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value === undefined) continue
      if (readBytes + value.byteLength > maxBytes) {
        if (truncateOnCap) {
          const take = maxBytes - readBytes
          if (take > 0) {
            chunks.push(value.subarray(0, take))
            readBytes += take
          }
        } else {
          readBytes = 0
          chunks.length = 0
        }
        capped = true
        void reader.cancel()
        break
      }
      chunks.push(value)
      readBytes += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(readBytes)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { bytes: merged, capped }
}

export async function readBoundedResponseBuffer(
  resp: Response,
  maxBytes: number,
): Promise<ArrayBuffer | 'too-large'> {
  const rawLen = resp.headers.get('content-length')
  if (rawLen !== null && rawLen.trim().length > 0) {
    const headerLen = Number(rawLen)
    if (Number.isFinite(headerLen) && headerLen > maxBytes) {
      void resp.body?.cancel()
      return 'too-large'
    }
  }
  if (resp.status === 204 || resp.status === 205 || resp.status === 304) {
    return new ArrayBuffer(0)
  }
  if (resp.body !== null && typeof resp.body.getReader === 'function') {
    const res = await readBoundedStreamBytes(resp.body, maxBytes, false)
    return res.capped ? 'too-large' : (res.bytes.buffer as ArrayBuffer)
  }
  const buffer = await resp.arrayBuffer()
  return buffer.byteLength > maxBytes ? 'too-large' : buffer
}

export function resolveModel3dFormat(target: string): Model3dFormat {
  const lower = target.trim().toLowerCase()
  if (lower.endsWith('.gltf')) return 'gltf'
  if (lower.endsWith('.obj')) return 'obj'
  if (lower.endsWith('.stl')) return 'stl'
  return 'glb'
}

export function buildModel3dViewerSrcDoc(options?: Model3dViewerOptions): string {
  const labels: Model3dViewerLabels = {
    ...DEFAULT_MODEL3D_LABELS,
    ...options?.labels,
  }
  const bridgeScript = options?.format === 'gltf' ? SANDBOX_FETCH_BRIDGE_SCRIPT : ''
  const hudButtons = (
    [
      ['reset', labels.reset, '↺', 0, 0],
      ['rotate', labels.rotate, '⟳', 1, 0],
      ['wireframe', labels.wireframe, '◇', 1, 0],
      ['grid', labels.grid, '▦', 1, 0],
      ['bg', labels.toggleBg, '◐', 1, 0],
      ['anim', labels.toggleAnim, '❚❚', 1, 1],
    ] as const
  )
    .map(([act, lbl, icon, press, hide]) => {
      const safe = escapeHtml(lbl)
      return `<button type="button" data-action="${act}" title="${safe}" aria-label="${safe}"${press ? ' aria-pressed="false"' : ''}${hide ? ' hidden' : ''}>${icon}</button>`
    })
    .join('')

  return (
    viewerHead(
      'body{position:relative;user-select:none;background:#0f141f;color:#e2e8f0}body.light{background:#eef2f6;color:#0f172a}' +
        '#c{width:100%;height:100%;display:block;touch-action:none;cursor:grab}#c:active{cursor:grabbing}#hud,#hud>button,#hint{border-radius:999px}' +
        '#hud{position:absolute;right:10px;bottom:10px;display:flex;gap:4px;padding:4px;background:rgba(15,23,42,.72);border:1px solid rgba(148,163,184,.28);backdrop-filter:blur(6px)}' +
        'body.light #hud{background:rgba(255,255,255,.86);border-color:rgba(15,23,42,.16)}' +
        '#hud>button{min-width:26px;height:24px;padding:0 6px;border:1px solid transparent;background:none;color:inherit;font:12px/1 sans-serif;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}' +
        '#hud>button:hover{background:rgba(148,163,184,.22)}#hud>button:focus-visible{outline:2px solid #38bdf8;outline-offset:1px}' +
        '#hud>button[aria-pressed="true"]{background:rgba(56,189,248,.26);border-color:rgba(56,189,248,.55)}#hud>button[hidden]{display:none}' +
        '#hint{position:absolute;left:10px;bottom:12px;padding:3px 8px;background:rgba(15,23,42,.56);font-size:11px;opacity:.85;pointer-events:none;transition:opacity .4s}' +
        'body.light #hint{background:rgba(255,255,255,.78)}#hint.fade{opacity:.25}',
      '<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/"}}</script>' +
        bridgeScript,
    ) +
    '<body><canvas id="c"></canvas>' +
    `<div id="hint">${escapeHtml(labels.hint)}</div>` +
    `<div id="hud" role="toolbar" aria-label="${escapeHtml(labels.controlsLabel)}">${hudButtons}</div>` +
    '<script type="module">' +
    viewerBootstrapScript('3d') +
    "const A='three/addons/',LD=n=>wt(import(`${A}loaders/${n}Loader.js`)),sa=(b,v)=>b.setAttribute('aria-pressed',String(!!v)),tr=(o,f)=>o&&o.traverse(f);" +
    "try{const[T,{GLTFLoader:G},{OrbitControls:O}]=await wt(Promise.all([import('three'),LD('GLTF'),import(A+'controls/OrbitControls.js')]))," +
    "c=document.getElementById('c'),R=new T.WebGLRenderer({canvas:c,antialias:true,alpha:true}),S=new T.Scene(),C=new T.PerspectiveCamera(45,1,.01,1e3),K=new O(C,c),V=(x,y,z)=>new T.Vector3(x,y,z),mat=(h,m,r)=>new T.MeshStandardMaterial({color:h,metalness:m,roughness:r});" +
    'R.setPixelRatio(Math.min(devicePixelRatio||1,2));C.position.set(2,1.6,2.8);S.add(new T.HemisphereLight(0xffffff,0x334155,1.1));' +
    'const l1=new T.DirectionalLight(0xffffff,1.7),l2=new T.DirectionalLight(0x93c5fd,.8);l1.position.set(4,6,4);l2.position.set(-4,-2,-3);S.add(l1,l2);K.enableDamping=true;K.autoRotateSpeed=1.6;' +
    'let mr=null,gr=null,mx=null,ck=new T.Clock(),ao=0,wo=0,go=0,ro=0,lo=0,ri=0,dp=0,il=0,dT=V(0,0,0),dP=V(2,1.6,2.8),' +
    "ab=document.querySelector('[data-action=\"anim\"]'),ht=document.getElementById('hint'),dh=()=>ht?.classList.add('fade');" +
    "on(c,'pointerdown',dh,{passive:true});on(c,'wheel',dh,{passive:true});" +
    'const dm=m=>{if(!m)return;for(const k in m)m[k]?.isTexture&&m[k].dispose?.();m.dispose?.();},' +
    'dz=o=>tr(o,n=>{n.geometry?.dispose?.();const ms=n.material;Array.isArray(ms)?ms.forEach(dm):dm(ms);}),' +
    'lp=()=>{ri=0;if(document.hidden)return;il=1;const dt=ck.getDelta();if(mx&&ao)mx.update(dt);dp=K.update();R.render(S,C);il=0;if(ao||ro||dp)rr();},' +
    'rr=()=>{if(!document.hidden&&!ri)ri=requestAnimationFrame(lp);};' +
    "K.addEventListener('change',()=>!il&&rr());on(K,'start',()=>{dp=1;rr();});on(K,'end',()=>{dp=1;rr();});" +
    "on(document,'visibilitychange',()=>{if(document.hidden){if(ri){cancelAnimationFrame(ri);ri=0;}return;}ck.getDelta();rr();});" +
    'const aw=()=>{tr(mr,o=>{if(!o.isMesh)return;const ms=Array.isArray(o.material)?o.material:[o.material];ms.forEach(m=>m&&"wireframe"in m&&(m.wireframe=!!wo));});rr();},' +
    'rz=()=>{const w=innerWidth||300,h=innerHeight||200;R.setSize(w,h,false);C.aspect=w/Math.max(1,h);C.updateProjectionMatrix();rr();},' +
    'rc=()=>{K.target.copy(dT);C.position.copy(dP);K.update();rr();};' +
    'var show=function(r,clips){if(!r)return;if(mx){mx.stopAllAction();mr&&mx.uncacheRoot(mr);}if(mr){S.remove(mr);dz(mr);}if(gr){S.remove(gr);dz(gr);}mr=r;' +
    'tr(r,o=>{if(!o.isMesh)return;o.geometry&&!o.geometry.attributes.normal&&o.geometry.computeVertexNormals();o.material||=mat(0x93c5fd,.15,.55);});' +
    'S.add(r);const b=new T.Box3().setFromObject(r),z=b.getSize(V(0,0,0)).length()||2,ct=b.getCenter(V(0,0,0));' +
    'dT.copy(ct);dP.copy(ct).add(V(z,z*.7,z));C.near=Math.max(.001,z/200);C.far=Math.max(1e3,z*100);C.updateProjectionMatrix();rc();' +
    'gr=new T.GridHelper(Math.max(4,Math.ceil(z*2)),12,0x475569,0x1e293b);gr.position.y=Number.isFinite(b.min.y)?b.min.y:0;gr.visible=!!go;S.add(gr);aw();mx=null;ao=0;ab.hidden=true;' +
    "const rm=!!matchMedia?.('(prefers-reduced-motion: reduce)').matches;" +
    'if(clips&&clips.length){mx=new T.AnimationMixer(r);clips.forEach(x=>mx.clipAction(x).play());ao=+!rm;if(rm)mx.update(0);ck.getDelta();ab.hidden=false;ab.textContent=ao?"❚❚":"▶";sa(ab,ao);}rr();};' +
    "on(document.getElementById('hud'),'click',ev=>{const b=ev.target?.closest?.('button');if(!b)return;const a=b.getAttribute('data-action');" +
    "if(a==='reset')return rc();let p;if(a==='rotate'){ro=p=+!ro;K.autoRotate=!!ro;}else if(a==='wireframe'){wo=p=+!wo;aw();}else if(a==='grid'){go=p=+!go;if(gr)gr.visible=!!go;}else if(a==='bg'){lo=p=+!lo;document.body.classList.toggle('light',!!lo);}else if(a==='anim'){ao=p=+!ao;if(ao)ck.getDelta();b.textContent=ao?'❚❚':'▶';}else return;sa(b,p);rr();});" +
    'const run=async(p,fn)=>{let X;try{X=await p;}catch(er){return off(er);}try{fn(X);}catch(er){fail(er);}},td=new TextDecoder();' +
    "rz();on(window,'resize',rz);on(window,'message',async e=>{if(e.source!==parent)return;const m=e.data;if(!m||m.type!==Q+'data')return;const f=m.format||(m.isGltf?'gltf':'glb');" +
    "if(f==='obj')return run(LD('OBJ'),({OBJLoader:B})=>show(new B().parse(td.decode(m.buffer)),[]));" +
    "if(f==='stl')return run(LD('STL'),({STLLoader:S_})=>{const g=new S_().parse(m.buffer);g.computeVertexNormals();show(new T.Mesh(g,mat(0x6ea8fe,.2,.5)),[]);});" +
    "try{new G().parse(f==='gltf'?td.decode(m.buffer):m.buffer,'',g=>{try{show(g.scene||(g.scenes&&g.scenes[0]),g.animations||[]);}catch(er){fail(er);}},fail);}catch(er){fail(er);}});" +
    "P(Q+'ready');}catch(e){off(e);}" +
    SCRIPT_CLOSE_TAG +
    '</body></html>'
  )
}

export function detectHostColorTheme(): 'light' | 'dark' {
  if (typeof document !== 'undefined') {
    const root = document.documentElement
    const attrTheme = root.dataset['theme']
    if (attrTheme === 'dark' || attrTheme === 'light') return attrTheme
    const hasCls = (c: string): boolean =>
      root.classList.contains(c) || !!document.body?.classList.contains(c)
    if (hasCls('dark')) return 'dark'
    if (hasCls('light')) return 'light'
    if (typeof globalThis.getComputedStyle === 'function') {
      const scheme = globalThis.getComputedStyle(root).colorScheme.trim().toLowerCase()
      if (scheme === 'dark' || scheme === 'light') return scheme
    }
  }
  return globalThis.matchMedia?.('(prefers-color-scheme: dark)')?.matches ? 'dark' : 'light'
}

export function buildMermaidViewerSrcDoc(options?: MermaidViewerOptions): string {
  const initialThemeExpr =
    options?.theme === 'dark'
      ? "'dark'"
      : options?.theme === 'light'
        ? "'default'"
        : "matchMedia('(prefers-color-scheme:dark)').matches?'dark':'default'"
  const colorSchemeCss = options?.theme ?? 'light dark'

  return (
    viewerHead(
      `html,body{background:transparent;color-scheme:${colorSchemeCss}}#stage,#canvas{display:flex;align-items:center;justify-content:center}#stage{width:100%;height:100%;overflow:hidden;cursor:grab;touch-action:none;user-select:none}#stage.drag{cursor:grabbing}#canvas{transform-origin:center;padding:12px;box-sizing:border-box}#m svg{max-width:100%;height:auto;display:block}`,
    ) +
    '<body><div id="stage"><div id="canvas"><div id="m"></div></div></div><script type="module">' +
    viewerBootstrapScript('mermaid') +
    "try{const{default:M}=await wt(import('https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.esm.min.mjs'));" +
    `let ct=${initialThemeExpr},ls='',sg=document.getElementById('stage'),cv=document.getElementById('canvas'),sc=1,tx=0,ty=0,dg=null,rs=0;` +
    "M.initialize({startOnLoad:false,securityLevel:'strict',theme:ct});" +
    'const ap=()=>{cv.style.transform=`translate(${tx.toFixed(1)}px,${ty.toFixed(1)}px) scale(${sc.toFixed(3)})`;},' +
    "pz=()=>P(Q+'zoom',{zoom:sc,transformed:sc!==1||tx!==0||ty!==0})," +
    'ss=n=>{sc=Math.min(3,Math.max(.5,Math.round(n*100)/100));ap();pz();},' +
    "ed=()=>{if(!dg)return;dg=null;sg.classList.remove('drag');pz();}," +
    "rd=async s=>{try{const o=await M.render('d'+(++rs),s);document.getElementById('m').innerHTML=o.svg;tx=0;ty=0;ss(1);P(Q+'rendered',{svg:o.svg,zoom:1});}catch(er){fail(er);}};" +
    "on(sg,'wheel',e=>{e.preventDefault();const ds=e.deltaMode===1?16:e.deltaMode===2?240:1,cl=Math.max(-300,Math.min(300,e.deltaY*ds));ss(sc*Math.exp(-cl*(e.ctrlKey?.01:.0018)));},{passive:false});" +
    "on(sg,'pointerdown',e=>{if(e.button!==0)return;dg={x:e.clientX,y:e.clientY,tx,ty};sg.classList.add('drag');sg.setPointerCapture?.(e.pointerId);});" +
    "on(sg,'pointermove',e=>{if(!dg)return;tx=dg.tx+(e.clientX-dg.x);ty=dg.ty+(e.clientY-dg.y);ap();});" +
    "on(sg,'pointerup',ed);on(sg,'pointercancel',ed);on(sg,'dblclick',()=>{tx=0;ty=0;ss(1);});" +
    "on(window,'message',async e=>{if(e.source!==parent)return;const m=e.data;if(!m)return;" +
    "if(m.type===Q+'viewport'){if(m.action==='in')ss(sc*1.25);else if(m.action==='out')ss(sc/1.25);else if(m.action==='reset'){tx=0;ty=0;ss(1);}return;}" +
    "if(m.type===Q+'theme'){ct=m.theme==='dark'?'dark':'default';document.documentElement.style.colorScheme=m.theme==='dark'?'dark':'light';M.initialize({startOnLoad:false,securityLevel:'strict',theme:ct});if(ls)await rd(ls);return;}" +
    "if(m.type===Q+'data'){ls=String(m.source||'');await rd(ls);}});" +
    "P(Q+'ready');}catch(e){off(e);}" +
    SCRIPT_CLOSE_TAG +
    '</body></html>'
  )
}
