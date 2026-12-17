let _duckPromise = null;

async function initDuckDB() {
    if (window.db) return window.db;
    console.log("Initializing DuckDB-WASM...");
    const duckdb = await import('https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.28.1-dev106.0/+esm');
    const JSDELIVR_BUNDLES = duckdb.getJsDelivrBundles();
    
    // Select a bundle based on browser checks
    const bundle = await duckdb.selectBundle(JSDELIVR_BUNDLES);
    
    // Instantiate the worker with lightweight capture-only WASM/V8 memory telemetry
    const workerPreamble = `
(function(){
  const refs = new Set();
  const track = (m) => { if (m && typeof m.buffer === 'object' && typeof WeakRef !== 'undefined') refs.add(new WeakRef(m)); };
  try {
    const OM = WebAssembly.Memory;
    if (OM && typeof Proxy !== 'undefined') WebAssembly.Memory = new Proxy(OM, { construct(t, a, nt) { const i = Reflect.construct(t, a, nt); track(i); return i; } });
    const wrapInst = (fn) => typeof fn === 'function' ? async function(){ const r = await fn.apply(this, arguments); try{ track(r?.instance?.exports?.memory); }catch(_){} return r; } : fn;
    WebAssembly.instantiate = wrapInst(WebAssembly.instantiate);
    if (WebAssembly.instantiateStreaming) WebAssembly.instantiateStreaming = wrapInst(WebAssembly.instantiateStreaming);
  } catch (_) {}
  self.addEventListener('message', (e) => {
    const d = e && e.data;
    if (!d || typeof d !== 'object' || !('__tvWorkerMemReq' in d)) return;
    e.stopImmediatePropagation();
    let wasmLinearBytes = 0, wasmResBytes = 0;
    for (const r of Array.from(refs)) {
      const m = r.deref ? r.deref() : null;
      if (!m) { refs.delete(r); continue; }
      try { wasmLinearBytes += (m.buffer && m.buffer.byteLength) || 0; } catch (_) {}
    }
    try {
      const ent = self.performance && self.performance.getEntriesByType ? self.performance.getEntriesByType('resource') : [];
      for (let i = 0; i < ent.length; i++) wasmResBytes += Number(ent[i]?.decodedBodySize || ent[i]?.encodedBodySize || 0);
    } catch (_) {}
    const pm = self.performance && self.performance.memory;
    self.postMessage({
      __tvWorkerMemRes: d.__tvWorkerMemReq,
      wasmLinearBytes,
      wasmResBytes,
      workerUsedBytes: pm ? Number(pm.usedJSHeapSize || 0) : 0,
      workerTotalBytes: pm ? Number(pm.totalJSHeapSize || 0) : 0
    });
  }, true);
})();
`;
    const worker_url = URL.createObjectURL(
        new Blob([workerPreamble, `importScripts("${bundle.mainWorker}");`], {type: 'text/javascript'})
    );

    const worker = new Worker(worker_url);
    window._tvDuckWorker = worker;
    let _memSeq = 0;
    window._tvQueryDuckWorkerMem = function (timeoutMs = 500) {
        return new Promise((resolve) => {
            if (!worker || typeof worker.postMessage !== 'function') return resolve(null);
            const id = ++_memSeq;
            const timer = setTimeout(() => { cleanup(); resolve(null); }, timeoutMs);
            const onMsg = (e) => {
                const d = e && e.data;
                if (d && d.__tvWorkerMemRes === id) { cleanup(); resolve(d); }
            };
            const cleanup = () => { clearTimeout(timer); worker.removeEventListener('message', onMsg); };
            worker.addEventListener('message', onMsg);
            try { worker.postMessage({ __tvWorkerMemReq: id }); } catch (_) { cleanup(); resolve(null); }
        });
    };
    const logger = new duckdb.ConsoleLogger();
    const db = new duckdb.AsyncDuckDB(logger, worker);
    
    await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
    URL.revokeObjectURL(worker_url);
    
    console.log("DuckDB-WASM Initialized Successfully!");
    window.db = db;
    // Increase WASM memory limit to prevent out-of-bounds crashes on Parquet decoding
    const conn = await db.connect();
    await conn.query(`PRAGMA memory_limit='1GB'`);
    await conn.close();
    
    // Let TradingView know the DB is ready
    window.dispatchEvent(new Event('DuckDBReady'));
    return db;
}

window._tvStartDuckDB = function () {
    if (!_duckPromise) {
        _duckPromise = initDuckDB().catch((err) => {
            console.error(err);
            return null;
        });
    }
    return _duckPromise;
};

if (window.__tvChartReady) {
    setTimeout(() => window._tvStartDuckDB(), 50);
} else {
    window.addEventListener('tv:chartReady', () => setTimeout(() => window._tvStartDuckDB(), 50), { once: true });
    setTimeout(() => window._tvStartDuckDB(), 25000);
}
