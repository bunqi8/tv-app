import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadBrokerKit() {
    const sb = { window: {}, globalThis: {} };
    sb.window = sb;
    sb.globalThis = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/broker_ui_kit.js'), 'utf8'), sb);
    return sb;
}

test('TVBrokerUIKit.paginate slices accurately, clamps out-of-range pages, and handles empty arrays', () => {
    const { TVBrokerUIKit } = loadBrokerKit();
    const empty = TVBrokerUIKit.paginate([], 3, 100);
    assert.equal(empty.total, 0);
    assert.equal(empty.page, 1);
    assert.equal(empty.totalPages, 1);
    assert.equal(empty.rows.length, 0);

    const items = Array.from({ length: 8303 }, (_, i) => i + 1);
    const p1 = TVBrokerUIKit.paginate(items, 1, 100);
    assert.equal(p1.rows.length, 100);
    assert.equal(p1.rows[0], 1);
    assert.equal(p1.rows[99], 100);
    assert.equal(p1.totalPages, 84);

    const pLast = TVBrokerUIKit.paginate(items, 999, 100);
    assert.equal(pLast.page, 84);
    assert.equal(pLast.rows.length, 3);
    assert.equal(pLast.rows[0], 8301);
    assert.equal(pLast.rows[2], 8303);

    const htmlSmall = TVBrokerUIKit.renderPaginationHtml('t', TVBrokerUIKit.paginate(items.slice(0, 20), 1, 50), {});
    assert.equal(htmlSmall, '');

    const htmlBig = TVBrokerUIKit.renderPaginationHtml('mt5_ledger', p1, {});
    assert.ok(htmlBig.includes('1–100'));
    assert.ok(htmlBig.includes('8,303'));
    assert.ok(htmlBig.includes('data-pg-key="mt5_ledger"'));
    assert.ok(htmlBig.includes('tv-bp-pg-jump'));
    assert.ok(htmlBig.includes('data-pg-to="84"'));
});

test('TVMt5Ledger paginates 8303 rows cleanly and strips float noise in price narration', () => {
    const sb = loadBrokerKit();
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/mt5_ledger.js'), 'utf8'), sb);
    const deals = Array.from({ length: 8303 }, (_, i) => ({
        ticket: 1000 + i,
        symbol: 'EURUSD',
        type: 'SELL',
        entry: 'OUT',
        volume: 0.01,
        price: 1.0683799999999999,
        profit: -0.13,
        swap: 0,
        commission: 0,
        fee: 0,
        time: 1797600000000 + i * 1000
    }));
    const built = sb.TVMt5Ledger.buildMt5Ledger(deals, 12925.16);
    assert.equal(built.entries.length, 8303);
    assert.ok(built.entries[0].description.includes('@ 1.06838'));
    assert.ok(!built.entries[0].description.includes('999999'));

    const html = sb.TVMt5Ledger.renderHtml({
        snap: { currencySym: '$', balance: 12925.16, history: deals },
        state: { page: 2, pageSize: 100 },
        theme: { border: '#ccc', bg: '#fff', subBg: '#f5f5f5', text: '#111', muted: '#666', accent: '#2962ff', pillBg: '#eee', isDark: false },
        thStyle: '',
        formatTime: (t) => String(t)
    });
    const rowCount = (html.match(/<tr>/g) || []).length - 1; // subtract thead tr
    assert.equal(rowCount, 100);
    assert.ok(html.includes('101–200'));
    assert.ok(html.includes('8,303'));
    assert.ok(!html.includes('Show All ('));
});

test('app_loader.js requests SHA-versioned URL on first fetch to avoid disk-cache double fetch', () => {
    const src = fs.readFileSync(path.join(ROOT, 'public/app_loader.js'), 'utf8');
    assert.ok(src.includes('?v=${encodeURIComponent(sha)}'));
    assert.ok(src.includes('b?`?_=${Date.now()}`:`?v=${encodeURIComponent(sha)}`'));
});

test('fyers_account_stream _dedupeGet and mt5_api cooldowns prevent duplicate bursts', () => {
    const fasSrc = fs.readFileSync(path.join(ROOT, 'public/features/fyers_account_stream.js'), 'utf8');
    assert.ok(fasSrc.includes('_dedupeGet(key, ttlMs, fn, opts)'));
    assert.ok(fasSrc.includes("this._dedupeGet('positions'"));
    assert.ok(fasSrc.includes("this._dedupeGet('orders'"));
    assert.ok(fasSrc.includes("this._dedupeGet('funds'"));
    assert.ok(fasSrc.includes("this._dedupeGet('tradebook'"));

    const mt5Src = fs.readFileSync(path.join(ROOT, 'public/mt5_api.js'), 'utf8');
    assert.ok(mt5Src.includes('_lastSyncAccountsOkAt'));
    assert.ok(mt5Src.includes('g.dedupeAsync(this, k, 1500'));
    assert.ok(mt5Src.includes('g.dedupeAsync(this, `ord:'));
    assert.ok(mt5Src.includes('_lastPostSyncStateAt'));

    const tgSrc = fs.readFileSync(path.join(ROOT, 'public/features/mt5_tunnel_guard.js'), 'utf8');
    assert.ok(tgSrc.includes('function dedupeAsync('));
});

test('pnl_analytics removes stray period pager and indexes page 2+ rows by absolute index', () => {
    const src = fs.readFileSync(path.join(ROOT, 'public/features/pnl_analytics.js'), 'utf8');
    const pagerCalls = src.match(/renderPaginationHtml\(/g) || [];
    assert.equal(pagerCalls.length, 1);
    assert.ok(src.includes('const absIdx = pg.start + tIdx;'));
    assert.ok(src.includes('data-pnl-idx="${absIdx}"'));
    assert.ok(!src.includes('renderTablePagerHtml'));
});

test('bar_replay and fyers_indus_history handle >30d FYERS 5S cleanly and bound replay RAM buffers', () => {
    const rpSrc = fs.readFileSync(path.join(ROOT, 'public/features/bar_replay.js'), 'utf8');
    assert.ok(rpSrc.includes('rawMerged.length > 20000 ? rawMerged.slice(-20000) : rawMerged'));
    assert.ok(rpSrc.includes('this._rawForwardCursorIdx >= 1000 && this._rawForwardBars.length > 1000'));
    assert.ok(rpSrc.includes('const secTooOld = fromSec < (Math.floor(Date.now() / 1000) - 29 * 86400);'));
    assert.ok(rpSrc.includes("if (/^\\d*(S|T)$/i.test(String(tf || '')) && /invalid input|seconds/i.test(String(errMsg || ''))) continue;"));

    const fihSrc = fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8');
    assert.ok(fihSrc.includes("usedEndpoint = 'indus_30d_cap'"));
    assert.ok(fihSrc.includes("usedEndpoint !== 'indus_30d_cap'"));
});

test('FyersExpiredFno clamps weekly expiry cleanly, uses 30d window, retries 422 Invalid input, and datafeed returns nextTime on isEnd', async () => {
    const calls = [];
    const sb = {
        window: {}, globalThis: {},
        URLSearchParams,
        AbortSignal: { timeout: (ms) => ({ ms }) },
        fetch: async (url) => {
            calls.push(String(url));
            if (calls.length === 1) return { status: 422, json: async () => ({ s: 'error', code: -50, message: 'Invalid input' }) };
            return { status: 200, json: async () => ({ s: 'ok', candles: [[1774320000, 100, 105, 99, 104, 500]] }) };
        }
    };
    sb.window = sb; sb.globalThis = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_expired_fno.js'), 'utf8'), sb);
    const ef = sb.FyersExpiredFno;

    const endSec = ef.inferFnoApproxEndSec('NSE:NIFTY2632422900CE');
    assert.equal(new Date((endSec + 19800) * 1000).toISOString().slice(0, 10), '2026-03-24');
    assert.equal(ef.getExpiredFnoChunkWindowSec('1', 'NSE:NIFTY2632422900CE'), 25 * 86400);
    assert.equal(ef.getExpiredFnoChunkWindowSec('1', 'NSE:NIFTY26MAR22900CE'), 60 * 86400);

    const out = await ef.fetchExpiredFnoChunk({
        symbol: 'NSE:NIFTY2632422900CE', resolution: '1',
        fromSec: endSec - 90 * 86400, toSec: endSec + 5 * 86400
    }, { token: 'APP:TOK' });
    assert.equal(out.ok, true);
    assert.equal(calls.length, 2);
    assert.ok(calls[0].includes('range_to=2026-03-24'));
    assert.ok(calls[1].includes('range_from=2026-03-10')); // shrunk to safe 14d window

    // Verify 422 circuit breaker prevents repeat spam on same symbol
    let spamCalls = 0;
    const sb2 = { window: {}, globalThis: {}, URLSearchParams, AbortSignal: { timeout: (ms) => ({ ms }) }, fetch: async () => { spamCalls++; return { status: 422, json: async () => ({ s: 'error', code: -50, message: 'Invalid input' }) }; } };
    sb2.window = sb2; sb2.globalThis = sb2;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_expired_fno.js'), 'utf8'), sb2);
    const ef2 = sb2.FyersExpiredFno;
    const r1 = await ef2.fetchExpiredFnoChunk({ symbol: 'NSE:NIFTY2632422900CE', resolution: '1', fromSec: endSec - 25 * 86400, toSec: endSec }, { token: 'APP:TOK' });
    const countAfterFirst = spamCalls;
    const r2 = await ef2.fetchExpiredFnoChunk({ symbol: 'NSE:NIFTY2632422900CE', resolution: '1', fromSec: endSec - 25 * 86400, toSec: endSec }, { token: 'APP:TOK' });
    assert.equal(r1.ok, false);
    assert.equal(r2.cooldown, true);
    assert.equal(spamCalls, countAfterFirst); // ZERO repeat HTTP calls!

    // Verify FYERS Standard 10/day expired F&O quota response is persisted & blocks ALL further calls until IST midnight
    let quotaCalls = 0;
    const lsMap = new Map();
    const toasts = [];
    const sbQ = {
        window: {}, globalThis: {}, URLSearchParams,
        AbortSignal: { timeout: (ms) => ({ ms }) },
        localStorage: { getItem: (k) => lsMap.get(k) || null, setItem: (k, v) => lsMap.set(k, String(v)), removeItem: (k) => lsMap.delete(k) },
        FyersAPI: { showToast: (m) => toasts.push(m) },
        fetch: async () => {
            quotaCalls++;
            return {
                status: 422,
                json: async () => ({
                    code: -50, s: 'error', message: 'Invalid input',
                    data: { resolution: "You've reached the Standard plan limit of 10 requests/day for expired F&O intraday data." }
                })
            };
        }
    };
    sbQ.window = sbQ; sbQ.globalThis = sbQ;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_expired_fno.js'), 'utf8'), sbQ);
    const q1 = await sbQ.FyersExpiredFno.fetchExpiredFnoChunk({ symbol: 'NSE:NIFTY2632422900CE', resolution: '1', fromSec: endSec - 25 * 86400, toSec: endSec }, { token: 'APP:TOK' });
    const q2 = await sbQ.FyersExpiredFno.fetchExpiredFnoChunk({ symbol: 'NSE:NIFTY2631024500CE', resolution: '1', fromSec: endSec - 25 * 86400, toSec: endSec }, { token: 'APP:TOK' });
    assert.equal(q1.quotaExhausted, true);
    assert.equal(q2.quotaExhausted, true);
    assert.equal(q2.cooldown, true);
    assert.equal(quotaCalls, 1); // ZERO retry, ZERO calls on other symbols!
    assert.ok(q1.error.includes('10 requests/day'));
    assert.equal(toasts.length, 1);

    const dfSrc = fs.readFileSync(path.join(ROOT, 'public/datafeed.js'), 'utf8');
    assert.ok(dfSrc.includes('if (isEnd || deepHadError)'));
    assert.ok(dfSrc.includes('deepNextBarSec > 0 && deepNextBarSec < rawFrom'));
});

test('bar_replay _computeSafeAnchorOffsetMs ignores mid-candle Base-TF 1m bars and prevents 5m shift', () => {
    const src = fs.readFileSync(path.join(ROOT, 'public/features/bar_replay.js'), 'utf8');
    const m = src.match(/_computeSafeAnchorOffsetMs\(bars, res, stepMs, fallbackMs = 0\) \{[\s\S]*?\n        \}\n\n        _getAnchorOffsetMs/);
    assert.ok(m, '_computeSafeAnchorOffsetMs must exist');
    const fnSrc = 'function ' + m[0].replace(/\n\n        _getAnchorOffsetMs$/, '');
    const sb = { window: { __tvIsIndianSymbol: () => true }, symbol: 'NSE:NIFTY50-INDEX', Map, Math, Array, Number, Boolean, String };
    vm.runInNewContext(fnSrc, sb);
    // 10 consecutive 1m bars ending at 12:07 IST (mid-candle inside a 5m bucket)
    const base = Date.UTC(2026, 2, 18, 6, 28, 0); // 11:58 IST
    const bars1m = Array.from({ length: 10 }, (_, i) => ({ time: base + i * 60000 }));
    assert.equal(sb._computeSafeAnchorOffsetMs(bars1m, '5', 300000, bars1m[9].time), 0);
    assert.equal(sb._computeSafeAnchorOffsetMs(bars1m, '60', 3600000, bars1m[9].time), 900000);
    // Real 5m bars aligned to :00/:05/:10 with only the very last bar shifted mid-candle
    const bars5m = Array.from({ length: 8 }, (_, i) => ({ time: Date.UTC(2026, 2, 18, 6, 0, 0) + i * 300000 }));
    bars5m.push({ time: bars5m[7].time + 120000 });
    assert.equal(sb._computeSafeAnchorOffsetMs(bars5m, '5', 300000, bars5m[8].time), 0);
    assert.ok(src.includes('if (prev._lastSrcMs && barMs <= prev._lastSrcMs) continue;'));
});

test('bar_replay blocks silent multi-day jumps in _preloadedFutureChartBars and reports unfillable gaps', () => {
    const src = fs.readFileSync(path.join(ROOT, 'public/features/bar_replay.js'), 'utf8');
    assert.ok(src.includes('const maxPreloadJumpSec = chartSec >= 86400 ? (chartSec * 5) : (20 * 3600);'));
    assert.ok(src.includes('(Math.floor(Number(rem[0].time) / 1000) - fromSec) <= maxPreloadJumpSec'));
    assert.ok(src.includes('async _fillReplayGapIfNeeded(clean, gapFromSec, gapToSec, resHint ='));
    assert.ok(src.includes('this._reportReplayDataGap(gapFromSec, firstRelSec,'));
    assert.ok(src.includes('this._pausedOnDataGap = { fromSec: gapFromSec, toSec: firstRelSec,'));
    assert.ok(src.includes('if (this.playing) this.pause();'));
});

test('tv_bar_cache falls back to full decode on empty pushdown gap and normalizeSymbol adds NSE:/BSE: to bare *-INDEX', () => {
    const tvcSrc = fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8');
    assert.ok(tvcSrc.includes('partialRead = bars.length > 0;'));
    assert.ok(tvcSrc.includes('if (!bars.length && Number(meta.barCount || 0) > 0)'));
    assert.ok(tvcSrc.includes('tv_rd_${keyHash}_${++_pqSeq}.parquet'));
    assert.ok(tvcSrc.includes('let _clearEpoch = 0, _pqSeq = 0;'));
    assert.ok(tvcSrc.includes('await db.registerFileBuffer(pqName, src.slice());'));

    const fySrc = fs.readFileSync(path.join(ROOT, 'public/fyers_api.js'), 'utf8');
    const m = fySrc.match(/normalizeSymbol\(symbol\) \{[\s\S]*?\n    \}/);
    assert.ok(m);
    const sb = {};
    vm.runInNewContext('function ' + m[0], sb);
    assert.equal(sb.normalizeSymbol('NIFTY50-INDEX'), 'NSE:NIFTY50-INDEX');
    assert.equal(sb.normalizeSymbol('BANKNIFTY-INDEX'), 'NSE:NIFTYBANK-INDEX');
    assert.equal(sb.normalizeSymbol('SENSEX-INDEX'), 'BSE:SENSEX-INDEX');
    assert.equal(sb.normalizeSymbol('MCX:GOLDM26DEC121000PE'), 'MCX:GOLDM26DEC121000PE');
});

test('MCX/BSE/NSE exchange inference & Replay prefix preservation prevent wrong NSE:/bare -300 calls', () => {
    const mathSb = { window: {} };
    mathSb.globalThis = mathSb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/replay/math.js'), 'utf8'), mathSb);
    const { inferIndianExchange, fullSymName } = mathSb.TVReplayMath;

    assert.equal(inferIndianExchange('GOLDM26DEC121000PE'), 'MCX');
    assert.equal(inferIndianExchange('NSE:GOLDM26DEC121000PE'), 'MCX');
    assert.equal(inferIndianExchange('CRUDEOIL26DECFUT'), 'MCX');
    assert.equal(inferIndianExchange('SILVERM26DEC250000CE'), 'MCX');
    assert.equal(inferIndianExchange('NATGASMINI26DECFUT'), 'MCX');
    assert.equal(inferIndianExchange('SENSEX26DEC80000CE'), 'BSE');
    assert.equal(inferIndianExchange('NIFTY26DEC25000CE'), 'NSE');
    assert.equal(inferIndianExchange('XAUUSD'), '');
    assert.equal(inferIndianExchange('GOLDBEES-EQ'), '');

    assert.equal(fullSymName('GOLDM26DEC121000PE'), 'MCX:GOLDM26DEC121000PE');
    assert.equal(fullSymName('NSE:GOLDM26DEC121000PE'), 'MCX:GOLDM26DEC121000PE');
    assert.equal(fullSymName({ name: 'GOLDM26DEC121000PE', exchange: 'NSE' }), 'MCX:GOLDM26DEC121000PE');
    assert.equal(fullSymName({ name: 'GOLDM26DEC121000PE', exchange: 'MCX' }), 'MCX:GOLDM26DEC121000PE');

    const fySrc = fs.readFileSync(path.join(ROOT, 'public/fyers_api.js'), 'utf8');
    const m = fySrc.match(/normalizeSymbol\(symbol\) \{[\s\S]*?\n    \}/);
    assert.ok(m);
    const sb = {};
    vm.runInNewContext('function ' + m[0], sb);
    assert.equal(sb.normalizeSymbol('GOLDM26DEC121000PE'), 'MCX:GOLDM26DEC121000PE');
    assert.equal(sb.normalizeSymbol('NSE:GOLDM26DEC121000PE'), 'MCX:GOLDM26DEC121000PE');
    assert.equal(sb.normalizeSymbol('CRUDEOIL26DECFUT'), 'MCX:CRUDEOIL26DECFUT');
    assert.equal(sb.normalizeSymbol('SENSEX26DEC80000CE'), 'BSE:SENSEX26DEC80000CE');
    assert.equal(sb.normalizeSymbol('NIFTY26DEC25000CE'), 'NSE:NIFTY26DEC25000CE');
    assert.equal(sb.normalizeSymbol('GOLDBEES-EQ'), 'GOLDBEES-EQ');
    assert.equal(sb.normalizeSymbol('XAUUSD'), 'XAUUSD');

    const rpSrc = fs.readFileSync(path.join(ROOT, 'public/features/bar_replay.js'), 'utf8');
    assert.ok(rpSrc.includes('const fySym = this._canonicalFyersSym(this.symbol || clean);'));
    assert.ok(rpSrc.includes('const fySym = this._canonicalFyersSym(sym);'));
    assert.ok(rpSrc.includes('const newSym = self._resolveTrackedSymbol(symbolInfo?.name || self.symbol || \'\', symbolInfo);'));
    assert.ok(rpSrc.includes('if (this.playing) this.pause();\n                                    break;'));

    const dfSrc = fs.readFileSync(path.join(ROOT, 'public/datafeed.js'), 'utf8');
    assert.ok(dfSrc.includes('const liveFySym = /^(NSE|BSE|MCX):/i.test(symbolInfo.name) ? symbolInfo.name : `${symbolInfo.exchange}:${symbolInfo.name}`;'));
});
