export type Model3dFormat = 'glb' | 'gltf' | 'obj' | 'stl'

export const SANDBOX_FETCH_BRIDGE_SCRIPT =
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

export function resolveModel3dFormat(target: string): Model3dFormat {
  const lower = target.trim().toLowerCase()
  if (lower.endsWith('.gltf')) return 'gltf'
  if (lower.endsWith('.obj')) return 'obj'
  if (lower.endsWith('.stl')) return 'stl'
  return 'glb'
}

export function buildModel3dViewerSrcDoc(): string {
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    '<style>' +
    'html,body{margin:0;width:100%;height:100%;overflow:hidden;font-family:system-ui,sans-serif;user-select:none}' +
    'body{position:relative;background:#0f141f;color:#e2e8f0}' +
    'body.light{background:#eef2f6;color:#0f172a}' +
    '#c{width:100%;height:100%;display:block;touch-action:none;cursor:grab}' +
    '#c:active{cursor:grabbing}' +
    '#hud{position:absolute;right:10px;bottom:10px;display:flex;gap:4px;padding:4px;border-radius:999px;background:rgba(15,23,42,.72);border:1px solid rgba(148,163,184,.28);backdrop-filter:blur(6px)}' +
    'body.light #hud{background:rgba(255,255,255,.86);border-color:rgba(15,23,42,.16)}' +
    '#hud button{min-width:26px;height:24px;padding:0 6px;border:1px solid transparent;border-radius:999px;background:transparent;color:inherit;font-size:12px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}' +
    '#hud button:hover{background:rgba(148,163,184,.22)}' +
    '#hud button[aria-pressed="true"]{background:rgba(56,189,248,.26);border-color:rgba(56,189,248,.55)}' +
    '#hud button[hidden]{display:none}' +
    '#hint{position:absolute;left:10px;bottom:12px;padding:3px 8px;border-radius:999px;background:rgba(15,23,42,.56);font-size:11px;opacity:.85;pointer-events:none;transition:opacity .4s}' +
    'body.light #hint{background:rgba(255,255,255,.78)}' +
    '#hint.fade{opacity:.25}' +
    '</style>' +
    '<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/"}}</script>' +
    SANDBOX_FETCH_BRIDGE_SCRIPT +
    '</head><body>' +
    '<canvas id="c"></canvas>' +
    '<div id="hint">Drag rotate · Scroll zoom · Right-drag pan</div>' +
    '<div id="hud" role="toolbar" aria-label="3D controls">' +
    '<button type="button" data-action="reset" title="Reset view" aria-label="Reset view">↺</button>' +
    '<button type="button" data-action="rotate" title="Auto rotate" aria-label="Auto rotate" aria-pressed="false">⟳</button>' +
    '<button type="button" data-action="wireframe" title="Wireframe" aria-label="Wireframe" aria-pressed="false">◇</button>' +
    '<button type="button" data-action="grid" title="Grid" aria-label="Grid" aria-pressed="false">▦</button>' +
    '<button type="button" data-action="bg" title="Toggle background" aria-label="Toggle background" aria-pressed="false">◐</button>' +
    '<button type="button" data-action="anim" title="Play or pause animation" aria-label="Play or pause animation" aria-pressed="false" hidden>❚❚</button>' +
    '</div>' +
    '<script type="module">' +
    "var off=function(r){parent.postMessage({type:'swarm-stage-3d-offline',reason:String(r||'')},'*');};" +
    "try{var[T,{GLTFLoader:G},{OrbitControls:O}]=await Promise.all([import('three'),import('three/addons/loaders/GLTFLoader.js'),import('three/addons/controls/OrbitControls.js')]);" +
    "var c=document.getElementById('c'),R=new T.WebGLRenderer({canvas:c,antialias:true,alpha:true}),S=new T.Scene(),C=new T.PerspectiveCamera(45,1,0.01,1e3),K=new O(C,c);" +
    'R.setPixelRatio(Math.min(devicePixelRatio||1,2));C.position.set(2,1.6,2.8);' +
    'S.add(new T.HemisphereLight(0xffffff,0x334155,1.1));' +
    'var d1=new T.DirectionalLight(0xffffff,1.7);d1.position.set(4,6,4);S.add(d1);' +
    'var d2=new T.DirectionalLight(0x93c5fd,0.8);d2.position.set(-4,-2,-3);S.add(d2);' +
    'K.enableDamping=true;' +
    'var modelRoot=null,grid=null,mixer=null,clk=new T.Clock(),animOn=false,wireOn=false,gridOn=false,rotOn=false,lightOn=false;' +
    'var defT=new T.Vector3(0,0,0),defP=new T.Vector3(2,1.6,2.8);' +
    "var animBtn=document.querySelector('[data-action=\"anim\"]'),hint=document.getElementById('hint');" +
    "var dimHint=function(){if(hint)hint.classList.add('fade');};" +
    "c.addEventListener('pointerdown',dimHint,{passive:true});c.addEventListener('wheel',dimHint,{passive:true});" +
    'var applyWire=function(){if(!modelRoot)return;modelRoot.traverse(function(o){if(!o.isMesh)return;var ms=Array.isArray(o.material)?o.material:[o.material];for(var i=0;i<ms.length;i++){if(ms[i]&&"wireframe"in ms[i])ms[i].wireframe=wireOn;}});};' +
    'var rz=function(){var w=innerWidth||300,h=innerHeight||200;R.setSize(w,h,false);C.aspect=w/Math.max(1,h);C.updateProjectionMatrix();};' +
    'var resetCam=function(){K.target.copy(defT);C.position.copy(defP);K.update();};' +
    'var show=function(r,clips){if(!r)return;if(modelRoot)S.remove(modelRoot);if(grid)S.remove(grid);modelRoot=r;' +
    'r.traverse(function(o){if(!o.isMesh)return;if(o.geometry&&!o.geometry.attributes.normal)o.geometry.computeVertexNormals();if(!o.material)o.material=new T.MeshStandardMaterial({color:0x93c5fd,metalness:0.15,roughness:0.55});});' +
    'S.add(r);var b=new T.Box3().setFromObject(r),z=b.getSize(new T.Vector3()).length()||2,ct=b.getCenter(new T.Vector3());' +
    'defT.copy(ct);defP.copy(ct).add(new T.Vector3(z,z*0.7,z));' +
    'C.near=Math.max(0.001,z/200);C.far=Math.max(1000,z*100);C.updateProjectionMatrix();resetCam();' +
    'grid=new T.GridHelper(Math.max(4,Math.ceil(z*2)),12,0x475569,0x1e293b);grid.position.y=Number.isFinite(b.min.y)?b.min.y:0;grid.visible=gridOn;S.add(grid);' +
    'applyWire();mixer=null;animOn=false;animBtn.hidden=true;' +
    'if(clips&&clips.length>0){mixer=new T.AnimationMixer(r);for(var i=0;i<clips.length;i++)mixer.clipAction(clips[i]).play();animOn=true;animBtn.hidden=false;animBtn.textContent="❚❚";animBtn.setAttribute("aria-pressed","true");}};' +
    "document.getElementById('hud').addEventListener('click',function(ev){var btn=ev.target&&ev.target.closest?ev.target.closest('button'):null;if(!btn)return;var act=btn.getAttribute('data-action');" +
    "if(act==='reset'){resetCam();return;}" +
    "if(act==='rotate'){rotOn=!rotOn;K.autoRotate=rotOn;K.autoRotateSpeed=1.6;btn.setAttribute('aria-pressed',String(rotOn));return;}" +
    "if(act==='wireframe'){wireOn=!wireOn;applyWire();btn.setAttribute('aria-pressed',String(wireOn));return;}" +
    "if(act==='grid'){gridOn=!gridOn;if(grid)grid.visible=gridOn;btn.setAttribute('aria-pressed',String(gridOn));return;}" +
    "if(act==='bg'){lightOn=!lightOn;document.body.classList.toggle('light',lightOn);btn.setAttribute('aria-pressed',String(lightOn));return;}" +
    "if(act==='anim'){animOn=!animOn;btn.textContent=animOn?'❚❚':'▶';btn.setAttribute('aria-pressed',String(animOn));}});" +
    "rz();addEventListener('resize',rz);addEventListener('message',async function(e){var m=e.data;if(!m||m.type!=='swarm-stage-3d-data')return;try{var f=m.format||(m.isGltf?'gltf':'glb');" +
    "if(f==='obj'){var{OBJLoader:OB}=await import('three/addons/loaders/OBJLoader.js');show(new OB().parse(new TextDecoder().decode(m.buffer)),[]);return;}" +
    "if(f==='stl'){var{STLLoader:ST}=await import('three/addons/loaders/STLLoader.js');var gm=new ST().parse(m.buffer);gm.computeVertexNormals();show(new T.Mesh(gm,new T.MeshStandardMaterial({color:0x6ea8fe,metalness:0.2,roughness:0.5})),[]);return;}" +
    "new G().parse(f==='gltf'?new TextDecoder().decode(m.buffer):m.buffer,'',function(g){show(g.scene||(g.scenes&&g.scenes[0]),g.animations||[]);},off);}catch(err){off(err);}});" +
    '(function loop(){requestAnimationFrame(loop);var dt=clk.getDelta();if(mixer&&animOn)mixer.update(dt);K.update();R.render(S,C);})();' +
    "parent.postMessage({type:'swarm-stage-3d-ready'},'*');" +
    '}catch(e){off(e);}' +
    '</script></body></html>'
  )
}

export function buildMermaidViewerSrcDoc(): string {
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    '<style>' +
    'html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;font-family:system-ui,sans-serif;color-scheme:light dark}' +
    '#stage{width:100%;height:100%;overflow:hidden;display:flex;align-items:center;justify-content:center;cursor:grab;touch-action:none;user-select:none}' +
    '#stage.drag{cursor:grabbing}' +
    '#canvas{transform-origin:center center;display:flex;align-items:center;justify-content:center;padding:12px;box-sizing:border-box}' +
    '#m svg{max-width:100%;height:auto;display:block}' +
    '</style>' +
    '</head><body><div id="stage"><div id="canvas"><div id="m"></div></div></div><script type="module">' +
    "var off=function(r){parent.postMessage({type:'swarm-stage-mermaid-offline',reason:String(r||'')},'*');};" +
    "try{var{default:M}=await import('https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.esm.min.mjs');" +
    "M.initialize({startOnLoad:false,securityLevel:'strict',theme:matchMedia('(prefers-color-scheme:dark)').matches?'dark':'default'});" +
    "var stage=document.getElementById('stage'),cvs=document.getElementById('canvas'),sc=1,tx=0,ty=0,drag=null;" +
    "var apply=function(){cvs.style.transform='translate('+tx.toFixed(1)+'px,'+ty.toFixed(1)+'px) scale('+sc.toFixed(3)+')';};" +
    "var setSc=function(n){sc=Math.min(4,Math.max(0.25,Math.round(n*100)/100));apply();parent.postMessage({type:'swarm-stage-mermaid-zoom',zoom:sc},'*');};" +
    "stage.addEventListener('wheel',function(e){e.preventDefault();setSc(sc*(e.deltaY<0?1.15:1/1.15));},{passive:false});" +
    "stage.addEventListener('pointerdown',function(e){if(e.button!==0)return;drag={x:e.clientX,y:e.clientY,tx:tx,ty:ty};stage.classList.add('drag');if(stage.setPointerCapture)stage.setPointerCapture(e.pointerId);});" +
    "stage.addEventListener('pointermove',function(e){if(!drag)return;tx=drag.tx+(e.clientX-drag.x);ty=drag.ty+(e.clientY-drag.y);apply();});" +
    "var endDrag=function(){drag=null;stage.classList.remove('drag');};" +
    "stage.addEventListener('pointerup',endDrag);stage.addEventListener('pointercancel',endDrag);" +
    "stage.addEventListener('dblclick',function(){tx=0;ty=0;setSc(1);});" +
    "addEventListener('message',async function(e){var m=e.data;if(!m)return;" +
    "if(m.type==='swarm-stage-mermaid-viewport'){if(m.action==='in')setSc(sc*1.25);else if(m.action==='out')setSc(sc/1.25);else if(m.action==='reset'){tx=0;ty=0;setSc(1);}return;}" +
    "if(m.type!=='swarm-stage-mermaid-data')return;try{var out=await M.render('d'+Date.now(),String(m.source||''));document.getElementById('m').innerHTML=out.svg;tx=0;ty=0;setSc(1);parent.postMessage({type:'swarm-stage-mermaid-rendered',svg:out.svg,zoom:1},'*');}catch(err){off(err);}});" +
    "parent.postMessage({type:'swarm-stage-mermaid-ready'},'*');" +
    '}catch(e){off(e);}' +
    '</script></body></html>'
  )
}
