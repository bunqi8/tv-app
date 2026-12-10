/* Per-File SHA-256 IndexedDB Loader */
(function () {
  'use strict';
  if (window.__tvAppLoaderStarted) return;
  window.__tvAppLoaderStarted = 1;
  const cur = document.currentScript;
  let base = window.TV_APP_BASE || '';
  if (!base && cur?.src) try { base = new URL('./', cur.src).href; } catch (_) {}
  if (base && !base.endsWith('/')) base += '/';
  window.TV_APP_BASE = base;
  let hasInd = 0;
  try { hasInd = (localStorage.getItem('tv_remote_indicators') || '').length > 20; } catch (_) {}

  const WAVE1_SCRIPTS = [
    { src: 'flight_recorder.js?v=20261209cdn2' },
    { src: 'bar_limit_ui.js?v=20261209tip1' },
    { src: 'mt5_parquet.js?v=20261209tk1' },
    { src: 'datafeed.js?v=20261210rp6' },
    { src: 'cache.js?v=20261207fastboot3' },
    { src: 'script_repo_manager.js?v=20261207fastboot4' },
    { src: 'custom_indicators.js?v=20261210tfh1' },
    { src: 'fyers_api.js?v=20261210fyers6' },
    { src: 'mt5_api.js?v=20261210fyers4' },
    { src: 'main.js?v=20261210fyers9' }
  ];
  const WAVE2_SCRIPTS = [
    { src: 'duckdb-init.js?v=20261207fastboot3', type: 'module' },
    { src: 'dataset_timing.js?v=20261209tip1' },
    { src: 'options_chain.js?v=20261207fastboot3', type: 'module' },
    { src: 'preseeded_indicators.js?v=20261021a' },
    { src: 'custom_indicators_ui.js?v=20261207mob15' },
    { src: 'strategy_engine.js?v=20261125exec1' },
    { src: 'strategy_tester_ui.js?v=20261207smart1' },
    { src: 'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.39.0/min/vs/loader.min.js', external: 1 },
    { src: 'fyers_ui.js?v=20261209tip2' },
    { src: 'mt5_ui.js?v=20261209tip1' },
    { src: 'build_status.js?v=20261210tab1' },
    { src: 'paper_trading.js?v=20261210p2' },
    { src: 'trade_manager.js?v=20261210fyers2' },
    { src: 'fleet_mirror.js?v=20261205dock32' },
    { src: 'trade_ui.js?v=20261210fyers10' },
    { src: 'watchlist_ui.js?v=20261209tip1' }
  ];
  if (!hasInd) {
    const i = WAVE2_SCRIPTS.findIndex((s) => s.src.startsWith('preseeded_indicators.js'));
    if (i >= 0) WAVE1_SCRIPTS.splice(5, 0, WAVE2_SCRIPTS.splice(i, 1)[0]);
  }

  const DB='tv_asset_cache_v1',ST='scripts',SNAP='tv_asset_manifest_snap_v1::'+base,st=window.__tvAssetCacheStats={enabled:!1,mode:'direct',manifestSha:'',hits:0,misses:0,hitBytes:0,missBytes:0,errors:[],files:{}};
  let blobBlk=0,dbP=null,netAct=0,netQ=[];
  const stripQ=(p)=>String(p||'').split('?')[0].replace(/^\/+/,''),H=()=>document.head||document.documentElement;
  const runNet=(fn)=>new Promise((r,j)=>{const go=()=>{netAct++;Promise.resolve().then(fn).then(r,j).finally(()=>{netAct--;if(netQ.length&&netAct<12)netQ.shift()();});};if(netAct<12)go();else netQ.push(go);});
  const wait=(ms,fn)=>new Promise((r)=>{let ok=0;const f=(v)=>{if(!ok){ok=1;clearTimeout(t);r(v);}},t=setTimeout(()=>f(null),ms);try{fn(f);}catch(_){f(null);}});
  const direct=(it,wl,rej)=>{const sc=document.createElement('script'),cl=it.external?it.src:stripQ(it.src);sc.src=it.external?it.src:(base+it.src);sc.dataset.tvSrc=cl;sc.dataset.tvCache='direct';if(it.type)sc.type=it.type;else sc.async=!!it.external;if(!it.external){st.files[cl]='direct';if(wl)try{window.TVBootProgress?.trackModule?.(cl,'loading','net');}catch(_){}}const p=wl?new Promise((r,j)=>{sc.onload=()=>{if(!it.external)try{window.TVBootProgress?.trackModule?.(cl,'ok','net');}catch(_){}r(it.src);};sc.onerror=()=>{if(!it.external)try{window.TVBootProgress?.trackModule?.(cl,'error');}catch(_){}rej?j(new Error(cl)):r(it.src);};}):Promise.resolve(it.src);H().appendChild(sc);return p;};
  const canCache=(()=>{try{const q=new URLSearchParams(location.search||'');if(q.get('tv_nocache')==='1'||localStorage.getItem('tv_disable_sha_cache')==='1')return 0;if(q.get('tv_sha_cache')==='1')return 1;}catch(_){}const h=(location?.hostname||'').toLowerCase();return !!(h&&h!=='localhost'&&h!=='127.0.0.1'&&typeof indexedDB!=='undefined'&&typeof Blob!=='undefined'&&URL?.createObjectURL);})();
  const openDb=()=>dbP||(dbP=wait(600,(f)=>{const r=indexedDB.open(DB,1);r.onupgradeneeded=()=>{try{r.result.objectStoreNames.contains(ST)||r.result.createObjectStore(ST,{keyPath:'key'});}catch(_){}};r.onsuccess=()=>f(r.result||null);r.onerror=r.onblocked=()=>f(null);}));
  const idb=(db,m,fn)=>db?wait(400,(f)=>{const tx=db.transaction(ST,m),rq=fn(tx.objectStore(ST));if(rq){rq.onsuccess=()=>f(rq.result??null);rq.onerror=()=>f(null);}else{tx.oncomplete=()=>f(1);tx.onerror=()=>f(0);}}):Promise.resolve(null);
  const sha16=async(b)=>crypto?.subtle?.digest?Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)).slice(0,8),(x)=>x.toString(16).padStart(2,'0')).join(''):'';
  const getMan=async()=>{const isTab=typeof window!=='undefined'&&window.TV_APP_PREVIEW_SCOPE==='tab';let s=null,v='';try{v=(isTab?sessionStorage.getItem('tv_app_ver_tab'):localStorage.getItem('tv_app_ver'))||'';const p=JSON.parse(localStorage.getItem(SNAP)||'null');if(p?.schema==='tv_asset_manifest_v1'&&p.files)s=p;}catch(_){}const isRel=performance?.getEntriesByType?.('navigation')?.[0]?.type==='reload';if(s&&!isRel&&v&&String(s.short_sha||'').slice(0,12)===v){st.fromSnap=1;return s;}const c=typeof AbortController!=='undefined'?new AbortController():null,t=c?setTimeout(()=>c.abort(),s?550:1600):0;try{const r=await fetch(`${base}asset_manifest.json?_=${Date.now()}`,{cache:'no-store',signal:c?.signal});if(r?.status===404)return{missing:1};const j=r?.ok?await r.json():null;if(j?.schema!=='tv_asset_manifest_v1'||!j.files)throw 0;try{localStorage.setItem(SNAP,JSON.stringify(j));if(j.short_sha){const sv=String(j.short_sha).slice(0,12);if(isTab)sessionStorage.setItem('tv_app_ver_tab',sv);else localStorage.setItem('tv_app_ver',sv);}}catch(_){}return j;}catch(_){if(s){st.fromSnap=1;return s;}return null;}finally{if(t)clearTimeout(t);}};
  const prep=async(it,man,db)=>{if(it.external||blobBlk||!man?.files)return{it};const cl=stripQ(it.src),sha=String(man.files[cl]||'');if(!sha)return{it};const key=`${cl}@${sha}`,hit=await idb(db,'readonly',(s)=>s.get(key));if(hit?.code&&!/^\s*</.test(hit.code)){st.hits++;st.hitBytes+=hit.size||hit.code.length;st.files[cl]='idb';return{it,cl,code:hit.code,blob:1,hit:1};}const net=async(b)=>{for(let a=0;a<2;a++){const r=await runNet(()=>fetch(`${base}${cl}${b?`?_=${Date.now()}`:''}`,{cache:b?'no-store':'default'}));if(r?.ok){const buf=await r.arrayBuffer(),code=new TextDecoder().decode(buf);if(!code||/^\s*</.test(code))throw new Error('html');const got=await sha16(buf),exp=man.sizes?.[cl];return{code,size:buf.byteLength,ok:got?got===sha:(!exp||buf.byteLength===exp)};}if(a===0&&(r?.status===503||r?.status===429||r?.status>=500)){await new Promise((z)=>setTimeout(z,180));continue;}throw new Error(r?.status);}};try{let r=await net(0);if(!r.ok)r=await net(1);st.misses++;st.missBytes+=r.size;st.files[cl]='net';if(r.ok&&db)idb(db,'readwrite',(s)=>{s.put({key,sha,code:r.code,size:r.size,at:Date.now()});});return{it,cl,code:r.code,blob:1};}catch(e){st.errors.push(`${cl}:${e?.message||'err'}`);return{it};}};
  const inject=(p,wl,rej)=>{if(!p?.blob||blobBlk)return direct(p?p.it:{},wl,rej);const u=URL.createObjectURL(new Blob([`${p.code}\n//# sourceURL=${base}${p.cl}`],{type:'text/javascript'})),sc=document.createElement('script');sc.src=u;sc.dataset.tvSrc=p.cl;sc.dataset.tvCache=p.hit?'idb-sha':'net-sha';if(p.it.type)sc.type=p.it.type;else sc.async=!1;try{window.TVBootProgress?.trackModule?.(p.cl,'loading',p.hit?'idb':'net');}catch(_){}return new Promise((r,j)=>{sc.onload=()=>{try{URL.revokeObjectURL(u);window.TVBootProgress?.trackModule?.(p.cl,'ok',p.hit?'idb':'net');}catch(_){}r(p.it.src);};sc.onerror=()=>{try{URL.revokeObjectURL(u);sc.remove();window.TVBootProgress?.trackModule?.(p.cl,'error');}catch(_){}blobBlk=1;st.errors.push(`${p.cl}:fb`);direct(p.it,!0,rej).then(r,j);};H().appendChild(sc);});};
  const doneW2=()=>{window.__tvWave2Loaded=!0;try{window.TVBootProgress?.markStage?.('wave2','ok');window.dispatchEvent(new CustomEvent('tv:wave2Ready'));}catch(_){}return!0;};
  if(!canCache){st.mode='direct-host';WAVE1_SCRIPTS.forEach((it)=>direct(it,!1));window.__tvLoadWave2=()=>window.__tvWave2Promise||(window.TVBootProgress?.markStage?.('wave2','loading'),window.__tvWave2Promise=Promise.all(WAVE2_SCRIPTS.map((it)=>direct(it,!it.external&&it.type!=='module'))).then(doneW2));}else{st.enabled=!0;st.mode='idb-sha';const ctxP=Promise.all([getMan(),openDb()]).then(([man,db])=>{if(!man||man.missing||!man.files){st.enabled=!1;st.mode='direct-no-manifest';return{man:null,db};}st.manifestSha=String(man.short_sha||man.sha||'');return{man,db};});window.__tvLoadCachedScript=async(rel,o)=>{const c=await ctxP;return inject(await prep({src:String(rel||'').replace(/^\/+/,''),type:o?.type},c.man,c.db),!0,!0);};const w1P=ctxP.then(async({man,db})=>{if(!man){WAVE1_SCRIPTS.forEach((it)=>direct(it,!1));return 1;}const ps=await Promise.all(WAVE1_SCRIPTS.map((it)=>prep(it,man,db)));for(let i=0;i<ps.length;i++)await inject(ps[i],!0);return 1;});window.__tvLoadWave2=()=>window.__tvWave2Promise||(window.TVBootProgress?.markStage?.('wave2','loading'),window.__tvWave2Promise=Promise.all([ctxP,w1P]).then(async([c])=>{const ps=c.man?await Promise.all(WAVE2_SCRIPTS.map((it)=>prep(it,c.man,c.db))):WAVE2_SCRIPTS.map((it)=>({it}));await Promise.all(ps.map((p)=>inject(p,!p.it.external&&p.it.type!=='module')));return doneW2();}));}
  setTimeout(()=>{if(!window.__tvWave2Promise&&!window.__tvChartReady&&!window.__tvBootWidgetCalled&&window.__tvLoadWave2)window.__tvLoadWave2();},28000);
})();
