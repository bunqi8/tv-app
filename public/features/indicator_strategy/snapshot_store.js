/**
 * Persistent Strategy Snapshot Store (`window.TVStrategySnapshotStore`)
 * ---------------------------------------------------------------------
 * Dedicated IndexedDB database (`tv_strategy_snapshots_v1`) completely separate
 * from `TVBarCache`, so deleting bar cache NEVER deletes saved strategy accounts
 * or executed historical trades.
 *
 * Unified Account Model (1 Paper Account row per strategy + symbol + TF):
 *   - Canonical account ID: `paper_temp_strat_<stratSlug>_<bareSym>_<normRes>`
 *   - Two isolated internal ledgers inside IDB per account:
 *       `${accountId}::hl` (Headless)
 *       `${accountId}::tv` (TV Chart Only)
 *   - Auto-migrates & deduplicates legacy `paper_temp_hl_*` / `paper_temp_tv_*` keys.
 */
(function (root) {
    'use strict';

    const DB_NAME = 'tv_strategy_snapshots_v1';
    const DB_VER = 2;
    const META_STORE = 'meta';
    const CHUNK_STORE = 'chunks';
    const CHUNK_SIZE = 10000;
    const PREFIX_STRAT = 'paper_temp_strat_';
    const PREFIX_HL_LEGACY = 'paper_temp_hl_';
    const PREFIX_TV_LEGACY = 'paper_temp_tv_';

    let _dbPromise = null;
    let _hydrated = false;
    const _metaCache = new Map(); // ledgerKey (`${accountId}::hl|tv`) -> meta

    function slugKey(name, maxLen = 18) {
        return String(name || 'strategy')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, maxLen) || 'strategy';
    }

    function normSymSlug(symbol) {
        return String(symbol || '').trim().split(':').pop().toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 12);
    }

    function normResSlug(res) {
        const u = String(res || '').trim().toUpperCase();
        if (u === '1D' || u === 'D1' || u === 'DAY' || u === 'DAILY') return 'd';
        if (u === '1W' || u === 'W1' || u === 'WEEK' || u === 'WEEKLY') return 'w';
        if (u === '1MO' || u === '1MN' || u === 'MN1' || u === 'MN' || u === 'MONTH' || u === 'MONTHLY') return 'm';
        const mMin = /^(\d+)\s*M$/.exec(u);
        if (mMin) return mMin[1];
        const mHr = /^(\d+)\s*H$/.exec(u);
        if (mHr) return String(Number(mHr[1]) * 60);
        return u.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 6);
    }

    function normSource(src) {
        return String(src || '').toLowerCase() === 'tv_chart' || String(src || '').toLowerCase() === 'tv' ? 'tv_chart' : 'headless';
    }

    function srcShort(src) {
        return normSource(src) === 'tv_chart' ? 'tv' : 'hl';
    }

    function normRunMode(mode) {
        const m = String(mode || '').trim().toLowerCase();
        if (m === 'live' || m === 'main') return 'live';
        if (m === 'replay' || m === 'rpl') return 'replay';
        return 'bt';
    }

    function fullRunMode(mode) {
        const s = normRunMode(mode);
        return s === 'live' ? 'live' : (s === 'replay' ? 'replay' : 'backtest');
    }

    function normBrokerSlug(raw) {
        const s = String(raw || '').trim().toUpperCase().replace(/^MT5@/, '');
        if (!s || s === 'CHART') return '';
        if (s.includes('FIVEPERCENT') || s.includes('5%ERS') || s === '5ERS') return '5ers';
        if (s.includes('DERIV')) return 'deriv';
        if (s.includes('FYERS') || s === 'NSE' || s === 'BSE' || s === 'MCX') return 'fyers';
        if (s.includes('FTMO')) return 'ftmo';
        if (s.includes('EXNESS')) return 'exness';
        if (s.includes('ICMARKETS')) return 'icm';
        return s.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 8);
    }

    function shortBrokerDisplay(raw) {
        const slug = normBrokerSlug(raw);
        if (slug === '5ers') return '5%ers';
        if (slug === 'deriv') return 'Deriv';
        if (slug === 'fyers') return 'FYERS';
        if (slug === 'ftmo') return 'FTMO';
        if (slug === 'exness') return 'Exness';
        if (slug === 'icm') return 'ICM';
        const clean = String(raw || '').trim().replace(/^mt5@/i, '');
        return clean ? clean.slice(0, 12) : '';
    }

    function makeCanonicalAccountId(strategyName, combo = null) {
        const brk = normBrokerSlug(combo && (combo.broker || combo.server));
        const sym = normSymSlug(combo && (combo.symbol || combo.sym));
        const res = normResSlug(combo && (combo.res || combo.resolution));
        const parts = [brk, sym, res].filter(Boolean);
        const s = slugKey(strategyName, parts.length ? 16 : 26);
        return parts.length ? `${PREFIX_STRAT}${s}_${parts.join('_')}` : `${PREFIX_STRAT}${s}`;
    }

    function findAllMatchingAccounts(strategyName, sym, res, broker = '') {
        const brkSlug = normBrokerSlug(broker);
        const wantStrat = slugKey(strategyName, 18);
        const wantStrat16 = slugKey(strategyName, 16);
        const wantSym = normSymSlug(sym);
        const wantRes = normResSlug(res);
        const out = [];
        for (const g of listAccountsSync()) {
            const gBrk = normBrokerSlug(g.broker || g.hl?.broker || g.tv?.broker || '');
            const stratOk = slugKey(g.strategyName, 18) === wantStrat || (!brkSlug && slugKey(g.strategyName, 16) === wantStrat16);
            if (!stratOk || normSymSlug(g.symbol) !== wantSym || normResSlug(g.res) !== wantRes) continue;
            if (!brkSlug || !gBrk || gBrk === brkSlug) out.push(g);
        }
        return out.sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
    }

    function findMatchingAccountId(strategyName, sym, res, broker = '') {
        const exact = makeCanonicalAccountId(strategyName, { symbol: sym, res, broker });
        for (const k of [`${exact}::bt::hl`, `${exact}::bt::tv`, `${exact}::live::hl`, `${exact}::live::tv`, `${exact}::replay::hl`, `${exact}::replay::tv`, `${exact}::hl`, `${exact}::tv`]) {
            if (_metaCache.has(k)) return exact;
        }
        const matches = findAllMatchingAccounts(strategyName, sym, res, broker);
        return matches.length ? matches[0].accountId : exact;
    }

    function makeFreshAccountId(strategyName, combo = null, extraIds = []) {
        const base = makeCanonicalAccountId(strategyName, combo);
        const taken = new Set(Array.isArray(extraIds) ? extraIds.map((x) => String(x || '')) : []);
        for (const k of _metaCache.keys()) taken.add(parseAccountIdFromLedgerKey(k));
        let n = 2;
        while (taken.has(`${base}_r${n}`) && n < 500) n++;
        return `${base}_r${n}`;
    }

    function resolveBoundMetaSync(accountId) {
        const aid = parseAccountIdFromLedgerKey(accountId);
        if (!aid) return null;
        const m = getMetaSync(aid, 'headless', 'backtest') || getMetaSync(aid, 'tv_chart', 'backtest') || getMetaSync(aid);
        const acc = root.PaperTrading?.getAccountById?.(aid) || null;
        const cfg = root.TVIndicatorStrategyStore?.getConfigSync?.(aid) || null;
        const symbol = String(m?.symbol || cfg?.boundSymbol || '').trim();
        const res = String(m?.res || cfg?.boundRes || '').trim();
        const rawBrk = String(m?.broker || acc?.boundServer || cfg?.boundServer || cfg?.boundBroker || '').trim();
        const brkSlug = normBrokerSlug(rawBrk);
        const brokerKey = brkSlug === 'fyers' ? 'fyers' : (rawBrk ? 'mt5' : '');
        const server = brokerKey === 'fyers' ? '' : rawBrk.replace(/^mt5@/i, '');
        let currency = String(m?.currency || acc?.currency || '').toUpperCase();
        if (!currency && symbol) {
            currency = /^(NSE|BSE|MCX):/i.test(symbol) || /NIFTY|SENSEX|BANKEX/i.test(symbol) ? 'INR' : 'USD';
        }
        if (!symbol && !server && !currency) return null;
        return { accountId: aid, symbol, res, brokerKey, server, broker: rawBrk, brokerLabel: shortBrokerDisplay(rawBrk), currency: currency || 'USD' };
    }

    function getBoundCurrencyForStrategy(stratName, buf = null, explicitAccId = '') {
        const tryIds = [explicitAccId, root.TVBrokerPanel?.inspectedPaperAccountId, buf?.tempAccountId].filter(Boolean);
        const want = String(stratName || '').trim().toLowerCase();
        for (const id of tryIds) {
            const s = String(id);
            if (!s || s === '__sandbox__') continue;
            const bm = resolveBoundMetaSync(s);
            if (!bm || !bm.currency) continue;
            const acc = root.PaperTrading?.getAccountById?.(s) || null;
            const m = getMetaSync(s);
            const accStrat = String(acc?.strategyName || m?.strategyName || '').trim().toLowerCase();
            if (s === explicitAccId || s === buf?.tempAccountId || (want && accStrat === want)) {
                return bm.currency === 'INR' ? 'INR' : 'USD';
            }
        }
        return '';
    }

    // Back-compat alias (accepts old 3-arg signature but always returns canonical 1-row ID)
    function makeAccountId(strategyName, signalSource = 'headless', combo = null) {
        return makeCanonicalAccountId(strategyName, combo);
    }

    function parseAccountIdFromLedgerKey(key) {
        const s = String(key || '');
        const idx = s.indexOf('::');
        return idx > 0 ? s.slice(0, idx) : s;
    }

    function makeLedgerKey(accountId, signalSource = 'headless', runMode = 'backtest') {
        const aid = parseAccountIdFromLedgerKey(accountId);
        return `${aid}::${normRunMode(runMode)}::${srcShort(signalSource)}`;
    }

    function parseModeFromLedgerKey(key) {
        const s = String(key || '').toLowerCase();
        if (s.includes('::live::')) return 'live';
        if (s.includes('::replay::')) return 'replay';
        return 'backtest';
    }

    function isLegacySplitId(accountId) {
        const s = String(accountId || '');
        return s.startsWith(PREFIX_HL_LEGACY) || s.startsWith(PREFIX_TV_LEGACY);
    }

    function isUnifiedStrategyId(accountId) {
        return String(accountId || '').startsWith(PREFIX_STRAT);
    }

    function isPersistentSandboxId(accountId) {
        const aid = parseAccountIdFromLedgerKey(accountId);
        return isUnifiedStrategyId(aid) || isLegacySplitId(aid);
    }

    function parseSourceFromAccountId(accountId) {
        const s = String(accountId || '').toLowerCase();
        if (s.endsWith('::tv') || s.includes('::tv::') || s.startsWith(PREFIX_TV_LEGACY)) return 'tv_chart';
        if (s.endsWith('::hl') || s.includes('::hl::') || s.startsWith(PREFIX_HL_LEGACY)) return 'headless';
        return '';
    }

    function compactSignal(sig) {
        if (!sig || typeof sig !== 'object') return sig;
        const out = {
            time: Number(sig.time || 0),
            action: String(sig.action || ''),
            price: Number(sig.price || 0),
        };
        if (sig.chainId) out.chainId = String(sig.chainId);
        if (sig.tag) out.tag = String(sig.tag);
        if (Number(sig.qty) > 0) out.qty = Number(sig.qty);
        if (Number(sig.sl) > 0) out.sl = Number(sig.sl);
        if (Number(sig.tp) > 0) out.tp = Number(sig.tp);
        if (Number(sig.beTrigger) > 0) out.beTrigger = Number(sig.beTrigger);
        if (sig.replaceChain) out.replaceChain = true;
        if (sig.legOnly) out.legOnly = true;
        if (sig.symbol) out.symbol = String(sig.symbol);
        return out;
    }

    function estimateSizeBytes(meta, signals = []) {
        let metaLen = 0;
        try { metaLen = JSON.stringify(meta || {}).length; } catch (_) { metaLen = 512; }
        const n = Array.isArray(signals) ? signals.length : Number(meta?.signalCount || 0);
        // Sample real compact JSON size when rows are in memory
        let avg = 72;
        if (Array.isArray(signals) && signals.length) {
            const sample = signals.slice(0, Math.min(32, signals.length)).map(compactSignal);
            try { avg = Math.max(40, Math.round(JSON.stringify(sample).length / sample.length)); } catch (_) {}
        }
        return Math.max(0, metaLen + n * avg);
    }

    function formatBytes(bytes) {
        const b = Math.max(0, Number(bytes || 0));
        if (b < 1024) return `${b} B`;
        if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10240 ? 1 : 0)} KB`;
        return `${(b / (1024 * 1024)).toFixed(b < 10 * 1024 * 1024 ? 1 : 0)} MB`;
    }

    function openDb() {
        if (_dbPromise) return _dbPromise;
        _dbPromise = new Promise((resolve) => {
            if (typeof indexedDB === 'undefined') { resolve(null); return; }
            let done = false;
            const finish = (v) => { if (!done) { done = true; resolve(v); } };
            const t = setTimeout(() => finish(null), 2000);
            try {
                const req = indexedDB.open(DB_NAME, DB_VER);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE, { keyPath: 'accountId' });
                    if (!db.objectStoreNames.contains(CHUNK_STORE)) {
                        const cs = db.createObjectStore(CHUNK_STORE, { keyPath: 'key' });
                        cs.createIndex('byAccount', 'accountId', { unique: false });
                    }
                };
                req.onsuccess = () => { clearTimeout(t); finish(req.result || null); };
                req.onerror = req.onblocked = () => { clearTimeout(t); finish(null); };
            } catch (_) { clearTimeout(t); finish(null); }
        });
        return _dbPromise;
    }

    function getAllFromStore(db, storeName) {
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(storeName, 'readonly');
                const req = tx.objectStore(storeName).getAll();
                req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
                req.onerror = () => resolve([]);
            } catch (_) { resolve([]); }
        });
    }

    function pickBetterMeta(a, b) {
        if (!a) return b;
        if (!b) return a;
        const aSig = Number(a.signalCount || 0), bSig = Number(b.signalCount || 0);
        const aEnd = Number(a.barSource?.lastBarMs || 0), bEnd = Number(b.barSource?.lastBarMs || 0);
        const aUp = Number(a.updatedAt || 0), bUp = Number(b.updatedAt || 0);
        if (aEnd !== bEnd) return aEnd > bEnd ? a : b;
        if (aSig !== bSig) return aSig > bSig ? a : b;
        return aUp >= bUp ? a : b;
    }

    async function migrateLegacyKeysIfNeeded(db, rows) {
        const legacyRows = rows.filter((r) => r && r.accountId && isLegacySplitId(r.accountId));
        if (!legacyRows.length) return rows;
        const byTarget = new Map();
        const toDelete = [];
        for (const r of legacyRows) {
            const src = r.signalSource || parseSourceFromAccountId(r.accountId) || 'headless';
            const canonId = makeCanonicalAccountId(r.strategyName || 'Strategy', { symbol: r.symbol, res: r.res });
            const lKey = makeLedgerKey(canonId, src);
            const prevBest = byTarget.get(lKey);
            const chosen = pickBetterMeta(prevBest ? prevBest.meta : null, r);
            if (chosen === r) {
                if (prevBest) toDelete.push(prevBest.oldKey);
                byTarget.set(lKey, { oldKey: r.accountId, canonId, lKey, src, meta: r });
            } else {
                toDelete.push(r.accountId);
            }
        }
        // Migrate winning legacy entries cleanly into canonical keys & prune duplicates
        for (const item of byTarget.values()) {
            const loaded = await loadSnapshotRaw(db, item.oldKey);
            if (loaded && loaded.meta) {
                const compactRows = (loaded.signals || []).map(compactSignal);
                const newMeta = { ...loaded.meta, accountId: item.canonId, ledgerKey: item.lKey, signalSource: item.src, persistentSandbox: true };
                await saveSnapshot(item.canonId, newMeta, compactRows, item.src);
            }
            toDelete.push(item.oldKey);
        }
        for (const oldId of new Set(toDelete)) {
            await deleteRawKey(db, oldId);
        }
        return getAllFromStore(db, META_STORE);
    }

    async function hydrateMetas() {
        if (_hydrated) return listMetasSync();
        const db = await openDb();
        _hydrated = true;
        if (!db) return [];
        let rows = await getAllFromStore(db, META_STORE);
        if (rows.some((r) => r && isLegacySplitId(r.accountId))) {
            rows = await migrateLegacyKeysIfNeeded(db, rows);
        }
        _metaCache.clear();
        for (const r of rows) {
            if (!r || !r.accountId) continue;
            const rawKey = String(r.ledgerKey || r.accountId || '');
            const src = normSource(r.signalSource || parseSourceFromAccountId(rawKey) || 'headless');
            const mode = r.runMode ? fullRunMode(r.runMode) : parseModeFromLedgerKey(rawKey);
            const baseId = r.baseAccountId || parseAccountIdFromLedgerKey(r.accountId);
            // Transparently map legacy `${aid}::hl`/`::tv` to `${aid}::bt::hl`/`::bt::tv` without moving 12MB chunks!
            const k = makeLedgerKey(baseId, src, mode);
            const prev = _metaCache.get(k);
            if (!prev || pickBetterMeta(prev, r) === r) {
                _metaCache.set(k, { ...r, accountId: baseId, baseAccountId: baseId, ledgerKey: k, rawDbKey: rawKey, signalSource: src, runMode: normRunMode(mode) });
            }
        }
        return listMetasSync();
    }

    function getMetaSync(accountId, signalSource = '', runMode = 'backtest') {
        const s = String(accountId || '');
        if (!s) return null;
        if (signalSource) return _metaCache.get(makeLedgerKey(s, signalSource, runMode)) || null;
        const m = normRunMode(runMode);
        return _metaCache.get(s) || _metaCache.get(makeLedgerKey(s, 'headless', m)) || _metaCache.get(makeLedgerKey(s, 'tv_chart', m)) || _metaCache.get(makeLedgerKey(s, 'headless', 'backtest')) || _metaCache.get(makeLedgerKey(s, 'tv_chart', 'backtest')) || null;
    }

    function getAccountLedgersSync(accountId, runMode = 'backtest') {
        const aid = parseAccountIdFromLedgerKey(accountId);
        const m = normRunMode(runMode);
        return {
            hl: _metaCache.get(`${aid}::${m}::hl`) || null,
            tv: _metaCache.get(`${aid}::${m}::tv`) || null,
        };
    }

    function getAccountModesSummarySync(accountId) {
        const aid = parseAccountIdFromLedgerKey(accountId);
        const modes = {
            bt: { hl: _metaCache.get(`${aid}::bt::hl`) || null, tv: _metaCache.get(`${aid}::bt::tv`) || null },
            live: { hl: _metaCache.get(`${aid}::live::hl`) || null, tv: _metaCache.get(`${aid}::live::tv`) || null },
            replay: { hl: _metaCache.get(`${aid}::replay::hl`) || null, tv: _metaCache.get(`${aid}::replay::tv`) || null },
        };
        const activeModes = [];
        if (modes.bt.hl || modes.bt.tv) activeModes.push('bt');
        if (modes.live.hl || modes.live.tv) activeModes.push('live');
        if (modes.replay.hl || modes.replay.tv) activeModes.push('replay');
        return { ...modes, activeModes };
    }

    function listAccountsSync() {
        const map = new Map();
        for (const m of _metaCache.values()) {
            if (!m || !m.accountId) continue;
            const aid = parseAccountIdFromLedgerKey(m.accountId);
            if (!map.has(aid)) map.set(aid, { accountId: aid, strategyName: m.strategyName, symbol: m.symbol, res: m.res, broker: m.broker, currency: m.currency || 'USD', initialCapital: Number(m.initialCapital || 100000), hl: null, tv: null, modes: { bt: { hl: null, tv: null }, live: { hl: null, tv: null }, replay: { hl: null, tv: null } }, sizeBytes: 0, updatedAt: 0 });
            const g = map.get(aid);
            const mk = normRunMode(m.runMode || parseModeFromLedgerKey(m.ledgerKey));
            const sk = normSource(m.signalSource) === 'tv_chart' ? 'tv' : 'hl';
            g.modes[mk][sk] = m;
            if (mk === 'bt' || !g[sk]) g[sk] = m;
            g.sizeBytes += Number(m.sizeBytes || 0);
            g.updatedAt = Math.max(g.updatedAt, Number(m.updatedAt || 0));
        }
        return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt);
    }

    function listMetasSync() {
        return Array.from(_metaCache.values()).sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
    }

    function getTotalSizeBytes() {
        let sum = 0;
        for (const m of _metaCache.values()) sum += Number(m?.sizeBytes || 0);
        return sum;
    }

    function deleteRawKey(db, rawKey) {
        return new Promise((resolve) => {
            try {
                const tx = db.transaction([META_STORE, CHUNK_STORE], 'readwrite');
                tx.objectStore(META_STORE).delete(rawKey);
                deleteAccountChunksInTx(tx.objectStore(CHUNK_STORE), rawKey);
                tx.oncomplete = () => resolve(true);
                tx.onerror = tx.onabort = () => resolve(false);
            } catch (_) { resolve(false); }
        });
    }

    function deleteAccountChunksInTx(store, ledgerKey) {
        return new Promise((resolve) => {
            try {
                const idx = store.index('byAccount');
                const req = idx.openKeyCursor(IDBKeyRange.only(ledgerKey));
                req.onsuccess = () => {
                    const cur = req.result;
                    if (!cur) { resolve(true); return; }
                    store.delete(cur.primaryKey);
                    cur.continue();
                };
                req.onerror = () => resolve(false);
            } catch (_) { resolve(false); }
        });
    }

    async function saveSnapshot(accountId, meta = {}, signals = null, signalSource = '', runMode = '') {
        const aid = parseAccountIdFromLedgerKey(accountId);
        if (!aid || !isPersistentSandboxId(aid)) return false;
        const src = normSource(signalSource || meta.signalSource || parseSourceFromAccountId(accountId));
        const mode = normRunMode(runMode || meta.runMode || parseModeFromLedgerKey(accountId));
        const lKey = makeLedgerKey(aid, src, mode);
        const prev = _metaCache.get(lKey) || {};
        const hasSigs = Array.isArray(signals);
        const compactRows = hasSigs ? signals.map(compactSignal) : null;
        const chunkCount = hasSigs ? Math.ceil(compactRows.length / CHUNK_SIZE) : Number(prev.chunkCount || 0);
        const signalCount = hasSigs ? compactRows.length : Number(meta.signalCount ?? prev.signalCount ?? 0);
        const rec = {
            ...prev,
            ...meta,
            accountId: aid,
            ledgerKey: lKey,
            rawDbKey: lKey,
            runMode: mode,
            signalSource: src,
            persistentSandbox: true,
            signalCount,
            chunkCount,
            updatedAt: Date.now(),
        };
        rec.sizeBytes = estimateSizeBytes(rec, hasSigs ? compactRows : null);
        _metaCache.set(lKey, rec);
        const db = await openDb();
        if (!db) return false;
        return new Promise((resolve) => {
            try {
                const stores = hasSigs ? [META_STORE, CHUNK_STORE] : [META_STORE];
                const tx = db.transaction(stores, 'readwrite');
                // Key stored in META_STORE uses `accountId` field as keyPath -> use ledgerKey for unified entries!
                tx.objectStore(META_STORE).put({ ...rec, accountId: lKey, baseAccountId: aid });
                if (hasSigs) {
                    const cs = tx.objectStore(CHUNK_STORE);
                    const oldChunks = Number(prev.chunkCount || 0);
                    for (let i = 0; i < chunkCount; i++) {
                        const start = i * CHUNK_SIZE;
                        cs.put({
                            key: `${lKey}#${i}`,
                            accountId: lKey,
                            idx: i,
                            rows: compactRows.slice(start, start + CHUNK_SIZE),
                        });
                    }
                    for (let i = chunkCount; i < oldChunks; i++) cs.delete(`${lKey}#${i}`);
                }
                tx.oncomplete = () => resolve(true);
                tx.onerror = tx.onabort = () => resolve(false);
            } catch (_) { resolve(false); }
        });
    }

    async function loadSnapshotRaw(db, rawKey) {
        const meta = await new Promise((resolve) => {
            try {
                const tx = db.transaction(META_STORE, 'readonly');
                const req = tx.objectStore(META_STORE).get(rawKey);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => resolve(null);
            } catch (_) { resolve(null); }
        });
        if (!meta) return null;
        const normMeta = { ...meta, accountId: meta.baseAccountId || parseAccountIdFromLedgerKey(rawKey), ledgerKey: rawKey };
        const chunkCount = Math.max(0, Number(meta.chunkCount || 0));
        if (!chunkCount) return { meta: normMeta, signals: [] };
        const signals = [];
        const chunks = await new Promise((resolve) => {
            try {
                const tx = db.transaction(CHUNK_STORE, 'readonly');
                const cs = tx.objectStore(CHUNK_STORE);
                const out = new Array(chunkCount);
                let pending = chunkCount;
                for (let i = 0; i < chunkCount; i++) {
                    const req = cs.get(`${rawKey}#${i}`);
                    req.onsuccess = () => { out[i] = req.result?.rows || []; if (--pending === 0) resolve(out); };
                    req.onerror = () => { out[i] = []; if (--pending === 0) resolve(out); };
                }
            } catch (_) { resolve([]); }
        });
        for (let i = 0; i < chunks.length; i++) {
            const rows = chunks[i];
            if (Array.isArray(rows)) for (let j = 0; j < rows.length; j++) signals.push(rows[j]);
        }
        return { meta: normMeta, signals };
    }

    async function loadSnapshot(accountId, signalSource = '', runMode = 'backtest') {
        const db = await openDb();
        if (!db) return null;
        const aid = parseAccountIdFromLedgerKey(accountId);
        const mode = normRunMode(runMode || parseModeFromLedgerKey(accountId));
        const src = normSource(signalSource || parseSourceFromAccountId(accountId) || 'headless');
        const lKey = makeLedgerKey(aid, src, mode);
        const cached = _metaCache.get(lKey);
        const tryKeys = [];
        if (cached?.rawDbKey) tryKeys.push(cached.rawDbKey);
        if (!tryKeys.includes(lKey)) tryKeys.push(lKey);
        // Zero-loss fallback for pre-3-mode `${aid}::hl`/`::tv` entries (mapped strictly to Backtest!)
        if (mode === 'bt') {
            const legacyKey = `${aid}::${srcShort(src)}`;
            if (!tryKeys.includes(legacyKey)) tryKeys.push(legacyKey);
        }
        for (const rawKey of tryKeys) {
            const res = await loadSnapshotRaw(db, rawKey);
            if (res && res.meta) {
                res.meta.ledgerKey = lKey;
                res.meta.rawDbKey = rawKey;
                res.meta.runMode = mode;
                res.meta.signalSource = src;
                _metaCache.set(lKey, res.meta);
                return res;
            }
        }
        return null;
    }

    async function deleteLedger(accountId, signalSource = 'headless', runMode = 'backtest') {
        const aid = parseAccountIdFromLedgerKey(accountId);
        const mode = normRunMode(runMode);
        const src = normSource(signalSource);
        const lKey = makeLedgerKey(aid, src, mode);
        const keys = [lKey];
        if (mode === 'bt') keys.push(`${aid}::${srcShort(src)}`);
        const cached = _metaCache.get(lKey);
        if (cached?.rawDbKey && !keys.includes(cached.rawDbKey)) keys.push(cached.rawDbKey);
        _metaCache.delete(lKey);
        const db = await openDb();
        if (!db) return true;
        for (const k of keys) await deleteRawKey(db, k);
        return true;
    }

    async function deleteSnapshot(accountId) {
        const aid = parseAccountIdFromLedgerKey(accountId);
        if (!aid) return false;
        const keys = [
            `${aid}::bt::hl`, `${aid}::bt::tv`,
            `${aid}::live::hl`, `${aid}::live::tv`,
            `${aid}::replay::hl`, `${aid}::replay::tv`,
            `${aid}::hl`, `${aid}::tv`, aid,
        ];
        for (const k of keys) _metaCache.delete(k);
        const db = await openDb();
        if (!db) return true;
        for (const k of keys) await deleteRawKey(db, k);
        return true;
    }

    function updateMetaStatus(accountId, patch = {}, signalSource = '', runMode = 'backtest') {
        const aid = parseAccountIdFromLedgerKey(accountId);
        const src = normSource(signalSource || parseSourceFromAccountId(accountId) || 'headless');
        const mode = normRunMode(runMode || parseModeFromLedgerKey(accountId));
        const lKey = makeLedgerKey(aid, src, mode);
        const cur = _metaCache.get(lKey);
        if (!cur) return null;
        const next = { ...cur, ...patch, runMode: mode, updatedAt: Date.now() };
        _metaCache.set(lKey, next);
        saveSnapshot(aid, next, null, next.signalSource, mode).catch(() => {});
        return next;
    }

    const api = {
        DB_NAME,
        CHUNK_SIZE,
        PREFIX_STRAT,
        PREFIX_HL: PREFIX_STRAT,
        PREFIX_TV: PREFIX_STRAT,
        normBrokerSlug,
        shortBrokerDisplay,
        normRunMode,
        fullRunMode,
        makeCanonicalAccountId,
        findAllMatchingAccounts,
        findMatchingAccountId,
        makeFreshAccountId,
        resolveBoundMetaSync,
        getBoundCurrencyForStrategy,
        makeAccountId,
        makeLedgerKey,
        parseModeFromLedgerKey,
        parseAccountIdFromLedgerKey,
        parseSourceFromAccountId,
        isLegacySplitId,
        isUnifiedStrategyId,
        isPersistentSandboxId,
        compactSignal,
        estimateSizeBytes,
        formatBytes,
        hydrateMetas,
        getMetaSync,
        getAccountLedgersSync,
        getAccountModesSummarySync,
        listAccountsSync,
        listMetasSync,
        getTotalSizeBytes,
        saveSnapshot,
        loadSnapshot,
        deleteLedger,
        deleteSnapshot,
        updateMetaStatus,
    };
    if (root) root.TVStrategySnapshotStore = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
