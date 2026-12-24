/**
 * Pure Range & Cached-Data Math (`window.TVRangeCacheMath`)
 * ---------------------------------------------------------
 * Zero DOM / `<head>` bytes; runs directly in `node --test`.
 * Resolves compatible cached bar feeds from `TVBarCache.listAllCaches()`,
 * computes timeline bar geometry (available cache, gap ticks, evaluated run,
 * active view filter, Live/Replay start pin), lag vs cache, and warmup-padded
 * custom compute-range bounds.
 */
(function (root) {
    'use strict';

    const DAY_MS = 86400000;
    const TF_SECONDS = { S: 1, D: 86400, W: 7 * 86400, M: 30 * 86400 };

    function normRes(r) {
        const s = String(r || '').trim().toUpperCase();
        if (!s) return '5';
        if (s === '1D' || s === 'D1' || s === 'DAY' || s === 'DAILY') return 'D';
        if (s === '1W' || s === 'W1' || s === 'WEEK' || s === 'WEEKLY') return 'W';
        if (s === '1MO' || s === '1MN' || s === 'MN1' || s === 'MN' || s === 'MONTH' || s === 'MONTHLY') return 'M';
        return s;
    }

    function bareSym(sym) {
        return String(sym || '').trim().split('|')[0].split(':').pop().toUpperCase().trim();
    }

    function resToSeconds(res) {
        const r = normRes(res);
        if (/^\d+S$/.test(r)) return Math.max(1, Number(r.slice(0, -1)) || 1);
        if (/^\d+$/.test(r)) return Math.max(60, (Number(r) || 1) * 60);
        return TF_SECONDS[r] || 300;
    }

    function brokerShortLabel(broker) {
        const raw = String(broker || '').trim();
        if (!raw) return 'Default';
        const u = raw.toUpperCase();
        if (u.startsWith('FYERS')) return 'Fyers';
        const stripped = raw.replace(/^MT5@/i, '');
        const parts = stripped.split('-').filter(Boolean);
        return parts.map((p) => {
            if (/^(DEMO|REAL|LIVE|TRIAL)$/i.test(p)) return p[0].toUpperCase() + p.slice(1).toLowerCase();
            if (p.length <= 5) return p.toUpperCase();
            return p[0].toUpperCase() + p.slice(1).toLowerCase();
        }).join(' ');
    }

    function fmtIsoDate(ms) {
        const n = Number(ms || 0);
        return n > 0 && Number.isFinite(n) ? new Date(n).toISOString().slice(0, 10) : '';
    }

    function fmtBarsCompact(count) {
        const n = Number(count || 0);
        if (!Number.isFinite(n) || n <= 0) return '0b';
        if (n >= 1000000) return `${(n / 1000000).toFixed(n >= 10000000 ? 1 : 2).replace(/\.?0+$/, '')}M b`;
        if (n >= 1000) return `${(n / 1000).toFixed(n >= 100000 ? 0 : 1).replace(/\.0$/, '')}K b`;
        return `${Math.round(n)}b`;
    }

    function fmtBytes(bytes) {
        const b = Number(bytes || 0);
        if (!Number.isFinite(b) || b <= 0) return '—';
        if (b >= 1048576) return `${(b / 1048576).toFixed(b >= 104857600 ? 0 : 1)} MB`;
        if (b >= 1024) return `${Math.round(b / 1024)} KB`;
        return `${Math.round(b)} B`;
    }

    function fmtLag(ms) {
        const diff = Number(ms || 0);
        if (!(diff > 0)) return '0m';
        const mins = Math.round(diff / 60000);
        if (mins < 60) return `${Math.max(1, mins)}m`;
        const hrs = Math.floor(mins / 60);
        if (hrs < 48) return `${hrs}h`;
        const days = Math.floor(hrs / 24);
        if (days < 60) return `${days}d`;
        return `${(days / 30).toFixed(1).replace(/\.0$/, '')}mo`;
    }

    function fmtSpanRange(startMs, endMs) {
        const a = fmtIsoDate(startMs), b = fmtIsoDate(endMs);
        if (a && b) return `${a} → ${b}`;
        return a || b || '—';
    }

    function spanOfMeta(m) {
        const s = Number(m?.earliestMs || 0) || (Number(m?.spanStartSec || 0) * 1000);
        const e = Number(m?.latestMs || 0) || (Number(m?.spanEndSec || 0) * 1000);
        return { startMs: s > 0 ? s : 0, endMs: e > 0 ? e : 0 };
    }

    function pickHigherCoverage(exact, base) {
        if (!exact) return base || null;
        if (!base) return exact;
        const es = spanOfMeta(exact), bs = spanOfMeta(base);
        const eSpan = es.endMs > es.startMs ? es.endMs - es.startMs : 0;
        const bSpan = bs.endMs > bs.startMs ? bs.endMs - bs.startMs : 0;
        const eCnt = Number(exact.barCount || 0), bCnt = Number(base.barCount || 0);
        if (bSpan > 0 && (eSpan === 0 || bSpan > eSpan * 1.5) && bCnt > eCnt * 2) return base;
        if (eSpan === 0 && bSpan === 0 && bCnt > eCnt * 4) return base;
        return exact;
    }

    function estimateBarsInSpan(rawMeta, wantRes) {
        const srcRes = normRes(rawMeta?.res);
        const dstRes = normRes(wantRes);
        const rawCnt = Number(rawMeta?.barCount || 0);
        if (!(rawCnt > 0) || srcRes === dstRes) return rawCnt;
        const srcSec = resToSeconds(srcRes), dstSec = resToSeconds(dstRes);
        if (dstSec > srcSec) return Math.max(1, Math.round(rawCnt / (dstSec / srcSec)));
        return rawCnt;
    }

    function normalizeGaps(meta) {
        const raw = Array.isArray(meta?.internalGaps) ? meta.internalGaps : [];
        const out = [];
        for (const g of raw) {
            if (!g) continue;
            const fromMs = Number(g.fromMs || (Number(g.from || g.start || 0) * 1000));
            const toMs = Number(g.toMs || (Number(g.to || g.end || 0) * 1000));
            if (fromMs > 0 && toMs > fromMs) out.push({ fromMs, toMs });
        }
        return out;
    }

    function matchSymbolCaches(caches, sym, wantRes) {
        const list = Array.isArray(caches) ? caches : [];
        const cleanBare = bareSym(sym);
        const isFyers = /^(NSE|BSE|MCX):/i.test(String(sym || '')) || /-(INDEX|EQ|FUT)$/i.test(cleanBare);
        const wr = normRes(wantRes);
        const matchFn = (strict) => list.filter((m) => {
            if (!m || !(Number(m.barCount || 0) > 0)) return false;
            if (!cleanBare) return false;
            const mb = bareSym(m.symbol);
            if (strict) {
                if (mb !== cleanBare && !mb.startsWith(cleanBare) && !cleanBare.startsWith(mb)) return false;
                return isFyers === String(m.broker || '').toUpperCase().startsWith('FYERS');
            }
            return mb === cleanBare;
        });
        let matched = matchFn(true);
        if (!matched.length && cleanBare) matched = matchFn(false);
        const byBroker = new Map();
        for (const m of matched) {
            const brk = String(m.broker || 'DEFAULT').toUpperCase();
            if (!byBroker.has(brk)) byBroker.set(brk, []);
            byBroker.get(brk).push(m);
        }
        const feeds = [];
        for (const [broker, rows] of byBroker.entries()) {
            rows.sort((a, b) => resToSeconds(a.res) - resToSeconds(b.res));
            const exact = rows.find((m) => normRes(m.res) === wr) || null;
            const isWm = wr === 'W' || wr === 'M';
            const isSec = /^\d+S$/.test(wr);
            const base = /^\d+$/.test(wr)
                ? (rows.find((m) => normRes(m.res) === '1') || null)
                : (isWm ? (rows.find((m) => normRes(m.res) === 'D') || null) : (isSec ? (rows.find((m) => normRes(m.res) === '5S' || normRes(m.res) === '1S') || null) : null));
            const effective = pickHigherCoverage(exact, base);
            const sp = effective ? spanOfMeta(effective) : { startMs: 0, endMs: 0 };
            const gaps = effective ? normalizeGaps(effective) : [];
            feeds.push({
                broker,
                label: brokerShortLabel(broker),
                compatible: Boolean(effective),
                effective,
                effectiveRes: effective ? normRes(effective.res) : '',
                isDerived: Boolean(effective && normRes(effective.res) !== wr),
                sourceNote: effective ? (normRes(effective.res) !== wr ? `${wr} from ${normRes(effective.res)}` : wr) : 'No compatible TF',
                startMs: sp.startMs,
                endMs: sp.endMs,
                rawBarCount: Number(effective?.barCount || 0),
                estBarCount: estimateBarsInSpan(effective, wr),
                compressedBytes: Number(effective?.compressedBytes || 0),
                gapCount: gaps.length,
                gaps,
                ttlLabel: String(effective?.ttlInfo?.label || ''),
                rows: rows.map((m) => {
                    const rsp = spanOfMeta(m);
                    const gArr = normalizeGaps(m);
                    return {
                        key: m.key || `${broker}:${m.symbol}::${m.res}`,
                        broker,
                        symbol: String(m.symbol || ''),
                        res: normRes(m.res),
                        rawRes: String(m.res || ''),
                        startMs: rsp.startMs,
                        endMs: rsp.endMs,
                        barCount: Number(m.barCount || 0),
                        compressedBytes: Number(m.compressedBytes || 0),
                        deltaBars: Number(m.deltaBars || 0),
                        deltaBytes: Number(m.deltaBytes || 0),
                        totalBars: Number(m.totalBars ?? (Number(m.barCount || 0) + Number(m.deltaBars || 0))),
                        totalBytes: Number(m.totalBytes ?? (Number(m.compressedBytes || 0) + Number(m.deltaBytes || 0))),
                        hasV3: Boolean(m.hasV3 || (m.v3 && m.v3.partCount > 0)),
                        v3PartCount: Number(m.v3?.partCount || 0),
                        policy: String(m.policy || ''),
                        friendlyBroker: String(m.friendlyBroker || ''),
                        gapCount: gArr.length,
                        gaps: gArr,
                        ranges: Array.isArray(m.ranges) ? m.ranges : [],
                        failedSpans: Array.isArray(m.failedSpans) ? m.failedSpans : [],
                        lastCall: m.lastCall || null,
                        callHistory: Array.isArray(m.callHistory) ? m.callHistory : [],
                        isSelectedSource: Boolean(effective && m.key === effective.key),
                        ttlLabel: String(m.ttlInfo?.label || ''),
                    };
                }),
            });
        }
        feeds.sort((a, b) => (Number(b.compatible) - Number(a.compatible)) || (b.endMs - b.startMs) || (b.rawBarCount - a.rawBarCount));
        return { feeds, allRows: feeds.flatMap((f) => f.rows) };
    }

    function normBrokerKey(raw) {
        const s = String(raw || '').trim().toUpperCase();
        if (!s) return '';
        if (s.startsWith('FYERS')) return 'FYERS';
        const stripped = s.replace(/^MT5@/, '').replace(/[^A-Z0-9]+/g, '');
        return stripped ? `MT5@${stripped}` : (s.startsWith('MT5') ? 'MT5' : '');
    }

    function findMt5AccountIdForBroker(accounts, broker) {
        const list = Array.isArray(accounts) ? accounts : [];
        const rawB = String(broker || '').trim().toUpperCase();
        if (!rawB || rawB.startsWith('FYERS')) return null;
        const wantSrv = rawB.startsWith('MT5@') ? rawB.slice(4).trim() : (rawB === 'MT5' ? '' : rawB);
        if (!wantSrv) {
            const conn = list.find((a) => a && a.connected !== false && a.id);
            return conn ? conn.id : (list[0]?.id || null);
        }
        const wantNorm = wantSrv.replace(/[^A-Z0-9]+/g, '');
        const exact = list.filter((a) => {
            if (!a || !a.id) return false;
            const sNorm = String(a.server || a.broker || '').toUpperCase().replace(/^MT5@/, '').replace(/[^A-Z0-9]+/g, '');
            return sNorm && (sNorm === wantNorm || (wantNorm.length >= 4 && sNorm.includes(wantNorm)));
        });
        const live = exact.find((a) => a.connected !== false);
        return (live || exact[0])?.id || null;
    }

    function pickActiveFeed(feeds, preferredBroker = '') {
        const list = Array.isArray(feeds) ? feeds : [];
        if (!list.length) return null;
        const want = String(preferredBroker || '').trim().toUpperCase();
        if (want) {
            const cleanWant = want.replace(/^MT5@/, '').replace(/[^A-Z0-9]+/g, '');
            const exact = list.find((f) => {
                const fb = String(f.broker || '').toUpperCase();
                const cleanFb = fb.replace(/^MT5@/, '').replace(/[^A-Z0-9]+/g, '');
                return fb === want || (cleanWant && cleanFb === cleanWant);
            });
            if (exact && exact.compatible) return exact;
        }
        return list.find((f) => f.compatible) || list[0];
    }

    function markActiveSource(allRows, activeFeed) {
        const actBrk = String(activeFeed?.broker || '').toUpperCase();
        const actKey = String(activeFeed?.effective?.key || '');
        return (Array.isArray(allRows) ? allRows : []).map((r) => ({
            ...r,
            isActiveSource: Boolean(actBrk && actKey && String(r.broker || '').toUpperCase() === actBrk && String(r.key || '') === actKey),
        }));
    }

    function resolveViewWindowMs(opts, availStartMs, availEndMs) {
        const endFallback = availEndMs > 0 ? availEndMs : Date.now();
        const live = opts?.isLiveEnd !== false;
        let endMs = live ? endFallback : (opts?.endDate ? Date.parse(`${opts.endDate}T23:59:59.999Z`) : endFallback);
        if (!Number.isFinite(endMs) || endMs <= 0) endMs = endFallback;
        const p = String(opts?.rangePreset || 'default').trim().toUpperCase();
        let startMs = availStartMs > 0 ? availStartMs : 0;
        if (p === 'CUSTOM' && opts?.startDate) {
            const parsed = Date.parse(`${opts.startDate}T00:00:00.000Z`);
            if (Number.isFinite(parsed) && parsed > 0) startMs = parsed;
        } else if (p === '1M') startMs = endMs - 30 * DAY_MS;
        else if (p === '3M') startMs = endMs - 90 * DAY_MS;
        else if (p === '6M') startMs = endMs - 183 * DAY_MS;
        else if (p === '1Y') startMs = endMs - 365 * DAY_MS;
        else if (p === '5Y') startMs = endMs - 5 * 365 * DAY_MS;
        if (availStartMs > 0 && startMs < availStartMs && p !== 'CUSTOM') startMs = availStartMs;
        return { startMs: Math.max(0, startMs), endMs: Math.max(startMs, endMs), isLiveEnd: live, preset: p };
    }

    function computeTimelineModel(input = {}) {
        const resSec = resToSeconds(input.res || '5');
        const cacheStart = Number(input.cacheStartMs || 0);
        const cacheEnd = Number(input.cacheEndMs || 0);
        const evalStart = Number(input.evalStartMs || 0);
        const evalEnd = Number(input.evalEndMs || 0);
        const viewStart = Number(input.viewStartMs || 0);
        const viewEnd = Number(input.viewEndMs || 0);
        const liveStart = Number(input.liveStartMs || 0);
        const starts = [cacheStart, evalStart, viewStart, liveStart].filter((x) => x > 0);
        const ends = [cacheEnd, evalEnd, viewEnd, liveStart].filter((x) => x > 0);
        const minMs = starts.length ? Math.min(...starts) : 0;
        const maxMs = ends.length ? Math.max(...ends) : 0;
        const span = maxMs > minMs ? (maxMs - minMs) : 0;
        const toPct = (ms) => (span > 0 && ms > 0) ? Math.max(0, Math.min(100, ((ms - minMs) / span) * 100)) : 0;
        const seg = (s, e) => {
            if (!(span > 0 && s > 0 && e > 0)) return { leftPct: 0, widthPct: 0 };
            const l = toPct(Math.max(minMs, s)), r = toPct(Math.min(maxMs, Math.max(s, e)));
            return { leftPct: Number(l.toFixed(2)), widthPct: Number(Math.max(0.8, r - l).toFixed(2)) };
        };
        const gapSegments = (Array.isArray(input.gaps) ? input.gaps : []).slice(0, 24).map((g) => ({
            ...seg(g.fromMs, g.toMs), fromMs: g.fromMs, toMs: g.toMs,
        }));
        const behindMs = (cacheEnd > 0 && evalEnd > 0 && cacheEnd > evalEnd + Math.max(resSec * 1000 * 2, 120000)) ? (cacheEnd - evalEnd) : 0;
        const isPartialRun = Boolean(input.partialRange || (cacheStart > 0 && evalStart > cacheStart + DAY_MS * 3 && !input.fromSnapshot));
        return {
            minMs, maxMs, hasSpan: span > 0,
            cache: cacheStart > 0 && cacheEnd >= cacheStart ? seg(cacheStart, cacheEnd) : { leftPct: 0, widthPct: 0 },
            evaluated: evalStart > 0 && evalEnd >= evalStart ? seg(evalStart, evalEnd) : { leftPct: 0, widthPct: 0 },
            view: viewStart > 0 && viewEnd >= viewStart ? seg(viewStart, viewEnd) : { leftPct: 0, widthPct: 0 },
            gapSegments,
            startPinPct: liveStart > 0 && span > 0 ? Number(toPct(liveStart).toFixed(2)) : -1,
            behindMs,
            hasNewerCache: behindMs > 0,
            isPartialRun,
        };
    }

    function computeWarmupStartSec(fromMs, res, warmupBars = 200) {
        const fMs = Number(fromMs || 0);
        if (!(fMs > 0)) return 0;
        const barSec = resToSeconds(res);
        const padFactor = barSec <= 86400 ? 1.45 : 1.15;
        const padBars = Math.max(50, Math.min(2000, Math.round(Number(warmupBars || 200))));
        return Math.max(0, Math.floor(fMs / 1000) - Math.ceil(padBars * barSec * padFactor));
    }

    const api = {
        DAY_MS, normRes, bareSym, resToSeconds, brokerShortLabel, normBrokerKey, findMt5AccountIdForBroker,
        fmtIsoDate, fmtBarsCompact, fmtBytes, fmtLag, fmtSpanRange,
        pickHigherCoverage, matchSymbolCaches, pickActiveFeed, markActiveSource,
        resolveViewWindowMs, computeTimelineModel, computeWarmupStartSec,
    };
    if (root) root.TVRangeCacheMath = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
