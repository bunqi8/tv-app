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
    const IDLE_TERMINATE_MS = 25000;
    let _activeConns = 0;
    let _idleTimer = null;
    const scheduleIdleReclaim = () => {
        if (_idleTimer) clearTimeout(_idleTimer);
        _idleTimer = setTimeout(() => {
            if (_activeConns > 0 || (window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive())) {
                scheduleIdleReclaim();
                return;
            }
            window._tvTerminateDuckDB('idle_25s');
        }, IDLE_TERMINATE_MS);
    };

    const origConnect = db.connect.bind(db);
    db.connect = async function (...args) {
        if (_idleTimer) { clearTimeout(_idleTimer); _idleTimer = null; }
        _activeConns++;
        const conn = await origConnect(...args);
        let closed = false;
        const release = () => {
            if (closed) return;
            closed = true;
            _activeConns = Math.max(0, _activeConns - 1);
            if (_activeConns === 0) scheduleIdleReclaim();
        };
        const safetyTimer = setTimeout(release, 15000);
        const origClose = typeof conn.close === 'function' ? conn.close.bind(conn) : null;
        conn.close = async function (...cArgs) {
            clearTimeout(safetyTimer);
            try { return origClose ? await origClose(...cArgs) : undefined; }
            finally { release(); }
        };
        return conn;
    };

    if (typeof db.registerFileBuffer === 'function') {
        const origReg = db.registerFileBuffer.bind(db);
        db.registerFileBuffer = async function (...args) {
            if (_idleTimer) { clearTimeout(_idleTimer); _idleTimer = null; }
            try { return await origReg(...args); }
            finally { if (_activeConns === 0) scheduleIdleReclaim(); }
        };
    }

    window._tvTerminateDuckDB = function (reason = 'manual') {
        if (_activeConns > 0 && reason === 'idle_25s') return false;
        if (_idleTimer) { clearTimeout(_idleTimer); _idleTimer = null; }
        const curDb = window.db;
        const curWorker = window._tvDuckWorker;
        window.db = null;
        window._tvDuckWorker = null;
        window._tvQueryDuckWorkerMem = null;
        _duckPromise = null;
        try { if (curDb && typeof curDb.terminate === 'function') curDb.terminate(); } catch (_) {}
        try { if (curWorker && typeof curWorker.terminate === 'function') curWorker.terminate(); } catch (_) {}
        window._tvDuckLastTerminated = { reason, at: Date.now() };
        try { window.dispatchEvent(new CustomEvent('DuckDBTerminated', { detail: { reason } })); } catch (_) {}
        return true;
    };

    window.db = db;
    // Increase WASM memory limit to prevent out-of-bounds crashes on Parquet decoding
    const conn = await db.connect();
    await conn.query(`PRAGMA memory_limit='1GB'`);
    await conn.close();
    scheduleIdleReclaim();

    // Let TradingView know the DB is ready
    window.dispatchEvent(new Event('DuckDBReady'));
    return db;
}

window._tvStartDuckDB = function () {
    if (!_duckPromise) {
        _duckPromise = initDuckDB().catch((err) => {
            console.error(err);
            _duckPromise = null;
            return null;
        });
    }
    return _duckPromise;
};
