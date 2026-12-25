/* Centralized DB Cache & Partition Management Hub (`window.TVCacheHub`).
 * Single source of truth used by Dataset Timing modal, Cache Manager UI, Strategy
 * Range Cache Bar, and Flight Recorder — eliminates duplicate fill/delete/policy code. */
(function (root) {
    'use strict';

    function isBaseTF(res) {
        if (root.TVPartitionPlan?.normalizeBaseRes) return Boolean(root.TVPartitionPlan.normalizeBaseRes(res));
        const raw = String(res || '').trim();
        if (raw === '1M' || /^(1MO|1MN|MN1|MN|MONTH|MONTHLY)$/i.test(raw)) return false;
        if (/^(1\s*m|M1|1)$/i.test(raw)) return true;
        if (/^(1D|D1|D|DAY|DAILY)$/i.test(raw)) return true;
        return /^(5\s*s|S5)$/i.test(raw);
    }

    function policyForRes(res) {
        return root.TVPartitionPlan?.policyForRes ? root.TVPartitionPlan.policyForRes(res) : null;
    }

    function friendlyBrokerName(broker) {
        const raw = String(broker || '').trim();
        const u = raw.toUpperCase();
        if (!raw) return 'Local';
        if (u.startsWith('FYERS')) return 'Fyers';
        if (u.includes('FIVEPERCENTONLINE')) return u.includes('REAL') ? '5%ers Real' : '5%ers Demo';
        if (root.TVRangeCacheMath?.brokerShortLabel) return root.TVRangeCacheMath.brokerShortLabel(raw);
        return raw.replace(/^MT5@/i, '').split('-').filter(Boolean).map((p) => p.length <= 4 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1).toLowerCase()).join(' ');
    }

    function findMt5AccId(broker) {
        const list = Array.isArray(root.MT5API?.accounts) ? root.MT5API.accounts : [];
        if (root.TVRangeCacheMath?.findMt5AccountIdForBroker) return root.TVRangeCacheMath.findMt5AccountIdForBroker(list, broker);
        const raw = String(broker || '').toUpperCase().trim();
        if (!raw.startsWith('MT5')) return null;
        const want = raw.startsWith('MT5@') ? raw.slice(4).replace(/[^A-Z0-9]+/g, '') : '';
        if (!want) return list[0]?.id || null;
        const hits = list.filter((a) => a?.id && String(a.server || a.broker || '').toUpperCase().replace(/[^A-Z0-9]+/g, '') === want);
        return (hits.find((a) => a.connected !== false) || hits[0])?.id || null;
    }

    async function listUnifiedSeries() {
        const bc = root.TVBarCache;
        const ps = root.TVPartitionStore;
        const v2Items = bc?.listAllCaches ? await bc.listAllCaches().catch(() => []) : [];
        const v3Mans = ps?.listManifests ? await ps.listManifests().catch(() => []) : [];
        const manByKey = new Map();
        for (const m of v3Mans) if (m?.key) manByKey.set(m.key, m);

        const seen = new Set();
        const merged = v2Items.map((it) => {
            seen.add(it.key);
            const man = manByKey.get(it.key) || null;
            const sum = man && ps?.summarizeManifest ? ps.summarizeManifest(man) : null;
            const hasDelta = Number(it.deltaBars || 0) > 0;
            const hasV3 = Boolean(sum && sum.partCount > 0);
            const engine = hasV3 ? 'v3' : (hasDelta ? 'v2+delta' : 'v2');
            const v2TotalBars = Number(it.barCount || 0) + Number(it.deltaBars || 0);
            const v2TotalBytes = Number(it.compressedBytes || 0) + Number(it.deltaBytes || 0);
            const totalBars = hasV3 ? Math.max(v2TotalBars, Number(sum.bars || 0)) : v2TotalBars;
            const totalBytes = hasV3 ? Math.max(v2TotalBytes, Number(sum.bytes || 0)) : v2TotalBytes;
            const dataStartCandidates = [it.earliestMs, sum?.minMs].filter((v) => Number(v) > 0);
            const effStartSec = dataStartCandidates.length ? Math.floor(Math.min(...dataStartCandidates) / 1000) : Number(it.spanStartSec || 0);
            const dataEndMs = Math.max(Number(it.latestMs || 0), Number(sum?.maxMs || 0));
            const effEndSec = dataEndMs > 0 ? Math.ceil(dataEndMs / 1000) : Number(it.spanEndSec || 0);
            let effRanges = Array.isArray(it.ranges) ? it.ranges.slice() : [];
            let effGaps = Array.isArray(it.internalGaps) ? it.internalGaps : [];
            let effFailedSpans = Array.isArray(it.failedSpans) ? it.failedSpans : [];
            if (hasV3 && man?.partitions && typeof man.partitions === 'object') {
                const verifiedSpans = [];
                for (const [pid, p] of Object.entries(man.partitions)) {
                    if (!p || !(Number(p.bars || 0) > 0)) continue;
                    const pb = root.TVPartitionPlan?.partitionBoundsMs?.(it.res, pid);
                    if (p.state === 'sealed') {
                        const s = pb ? Math.floor(pb.startMs / 1000) : Math.floor(Number(p.min_ms) / 1000);
                        const e = pb ? Math.ceil(pb.endMs / 1000) : Math.ceil(Number(p.max_ms) / 1000);
                        if (Number.isFinite(s) && Number.isFinite(e) && e > s) verifiedSpans.push({ start: s, end: e, isEnd: false });
                    } else if (Number(p.min_ms || 0) > 0 && Number(p.max_ms || 0) > Number(p.min_ms || 0)) {
                        // Verified open OPFS partition (e.g. active year 2026 with 507K bars): eliminate stale meta.ranges false gaps!
                        let s = Math.floor(Number(p.min_ms) / 1000);
                        const e = Math.ceil(Number(p.max_ms) / 1000);
                        if (pb && s <= Math.floor(pb.startMs / 1000) + 5 * 86400) s = Math.floor(pb.startMs / 1000);
                        if (Number.isFinite(s) && Number.isFinite(e) && e > s) verifiedSpans.push({ start: s, end: e, isEnd: false });
                    } else if (pb && Number(p.bars || 0) >= 400000) {
                        const s = Math.floor(pb.startMs / 1000);
                        const e = Math.min(Math.floor(Date.now() / 1000), Math.ceil(pb.endMs / 1000));
                        if (e > s) verifiedSpans.push({ start: s, end: e, isEnd: false });
                    }
                }
                if (verifiedSpans.length) {
                    const rawR = effRanges.concat(verifiedSpans).filter((r) => r && Number(r.end) > Number(r.start)).sort((a, b) => a.start - b.start);
                    const mergedR = [];
                    for (const r of rawR) {
                        const prev = mergedR[mergedR.length - 1];
                        if (prev && r.start <= prev.end + 60) { prev.end = Math.max(prev.end, r.end); prev.isEnd = Boolean(prev.isEnd || r.isEnd); }
                        else mergedR.push({ start: Number(r.start), end: Number(r.end), isEnd: Boolean(r.isEnd) });
                    }
                    effRanges = mergedR;
                    if (effEndSec > effStartSec) {
                        const gOut = [];
                        let cur = effStartSec;
                        for (const r of mergedR) {
                            if (r.end <= cur) continue;
                            if (r.start > cur + 60) gOut.push({ from: cur, to: Math.min(effEndSec, r.start) });
                            cur = Math.max(cur, r.end);
                            if (cur >= effEndSec) break;
                        }
                        if (cur < effEndSec - 60) gOut.push({ from: cur, to: effEndSec });
                        effGaps = gOut;
                    }
                    // Drop stale failedSpans already covered by verified OPFS partitions (or pre-inception before sealed history)
                    if (effFailedSpans.length) {
                        const hasSealed = Object.values(man.partitions).some((p) => p && p.state === 'sealed' && Number(p.bars || 0) > 0);
                        effFailedSpans = effFailedSpans.filter((fs) => {
                            const f = Number(fs?.from || 0), t = Number(fs?.to || 0);
                            if (!(t > f)) return false;
                            if (hasSealed && effStartSec > 0 && t <= effStartSec + 86400) return false;
                            const clampF = (hasSealed && effStartSec > 0 && f < effStartSec) ? effStartSec : f;
                            return !mergedR.some((r) => clampF >= r.start - 60 && t <= r.end + 60);
                        });
                    }
                }
            }
            return {
                ...it,
                ranges: effRanges,
                internalGaps: effGaps,
                failedSpans: effFailedSpans,
                friendlyBroker: friendlyBrokerName(it.broker),
                totalBars,
                totalBytes,
                hasV3,
                partitions: man?.partitions || null,
                serverFirstMs: Number(man?.server_first_ms || 0),
                inceptionYear: Number(man?.inception_year || 0),
                inceptionSource: String(man?.inception_source || ''),
                testerMode: String(man?.tester_mode || 'live_hcc_sync'),
                spanStartSec: effStartSec,
                spanEndSec: effEndSec,
                engine,
                v3: sum,
                storage: sum?.storage || 'idb',
                policy: sum?.policy || policyForRes(it.res)?.mode || 'legacy',
                policyLabel: policyForRes(it.res)?.label || 'Legacy Derived',
            };
        });

        for (const [key, man] of manByKey.entries()) {
            if (seen.has(key)) continue;
            const sum = ps?.summarizeManifest ? ps.summarizeManifest(man) : null;
            if (!sum || !sum.partCount) continue;
            const pol = policyForRes(man.res);
            const brk = String(man.broker || '').toUpperCase();
            merged.push({
                key,
                broker: brk,
                friendlyBroker: friendlyBrokerName(brk),
                symbol: String(man.symbol || '').toUpperCase(),
                res: String(man.res || '1'),
                tier: String(man.tier || pol?.tier || 'intraday'),
                barCount: sum.bars,
                deltaBars: 0,
                deltaBytes: 0,
                totalBars: sum.bars,
                totalBytes: sum.bytes,
                hasV3: true,
                partitions: man.partitions || null,
                serverFirstMs: Number(man.server_first_ms || 0),
                inceptionYear: Number(man.inception_year || 0),
                inceptionSource: String(man.inception_source || ''),
                testerMode: String(man.tester_mode || 'live_hcc_sync'),
                codec: 'parquet_zstd_i64',
                compressedBytes: sum.bytes,
                earliestMs: sum.minMs,
                latestMs: sum.maxMs,
                spanStartSec: sum.minMs ? Math.floor(sum.minMs / 1000) : 0,
                spanEndSec: sum.maxMs ? Math.ceil(sum.maxMs / 1000) : 0,
                ranges: sum.minMs && sum.maxMs ? [{ start: Math.floor(sum.minMs / 1000), end: Math.ceil(sum.maxMs / 1000), isEnd: sum.sealedCount > 0 }] : [],
                internalGaps: [],
                failedSpans: [],
                isEndReached: sum.sealedCount > 0,
                callHistory: [],
                wasteStats: { totalCalls: 0, newCalls: 0, partialCalls: 0, duplicateCalls: 0, totalReqSec: 0, totalOverlapSec: 0 },
                updatedAt: Number(man.updatedAt || 0),
                ttlInfo: { neverExpires: pol?.retentionMs === 0, label: pol?.retentionMs === 0 ? 'Forever' : '30d rolling cap' },
                engine: 'v3',
                v3: sum,
                storage: sum.storage || 'opfs',
                policy: sum.policy || pol?.mode || '',
                policyLabel: pol?.label || '',
            });
        }
        return merged.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }

    async function fillGaps(broker, symbol, res, opts = {}) {
        if (root.TVGapAutoHeal?.healSeriesGaps) return root.TVGapAutoHeal.healSeriesGaps(broker, symbol, res, { manual: true, ...opts });
        if (root.TVCacheManagerUI?.fillSeriesGaps) return root.TVCacheManagerUI.fillSeriesGaps(broker, symbol, res);
        return { ok: false, error: 'Gap healer unavailable' };
    }

    async function verifyPartitionRangeMeta(broker, symbol, res, fromSec, toSec) {
        const ps = root.TVPartitionStore, bc = root.TVBarCache;
        if (!ps?.getManifest || !ps?.readBars || !bc?.saveBars || !(toSec > fromSec)) return { verified: false };
        const brk = String(broker || '').toUpperCase(), sym = String(symbol || '').toUpperCase();
        const key = bc.makeSeriesKey ? bc.makeSeriesKey(brk, sym, res) : `${brk}:${sym}::${res}`;
        const man = await ps.getManifest(key).catch(() => null);
        if (!man?.partitions || !Object.keys(man.partitions).length) return { verified: false };
        const rd = await ps.readBars(brk, sym, res, fromSec, toSec).catch(() => null);
        const bars = Array.isArray(rd?.bars) ? rd.bars : [];
        if (bars.length < 2) return { verified: false, bars: bars.length };
        const stepMs = String(res || '').toUpperCase() === 'D' ? 86400000 : 60000;
        const maxAllowedGapMs = stepMs >= 86400000 ? 7 * 86400000 : 4.5 * 86400000;
        const firstSec = Math.floor(bars[0].time / 1000), lastSec = Math.ceil(bars[bars.length - 1].time / 1000);
        if (firstSec > fromSec + Math.ceil(maxAllowedGapMs / 1000) || lastSec < toSec - Math.ceil(maxAllowedGapMs / 1000)) {
            return { verified: false, bars: bars.length, reason: 'edge_gap' };
        }
        const subGaps = [];
        for (let i = 1; i < bars.length; i++) {
            const diff = Number(bars[i].time) - Number(bars[i - 1].time);
            if (diff > maxAllowedGapMs) subGaps.push({ from: Math.floor(bars[i - 1].time / 1000), to: Math.ceil(bars[i].time / 1000) });
        }
        if (subGaps.length) return { verified: false, bars: bars.length, subGaps };
        // Truly contiguous inside OPFS: restore missing meta.ranges record with zero network call!
        const meta = await bc.getMeta?.(brk, sym, res).catch(() => null);
        if (!meta) return { verified: false };
        await bc.saveBars(brk, sym, res, [], { fromSec: Math.min(fromSec, firstSec), toSec: Math.max(toSec, lastSec), verifiedHttp200: true, isEnd: false });
        return { verified: true, bars: bars.length, fromSec: Math.min(fromSec, firstSec), toSec: Math.max(toSec, lastSec) };
    }

    async function deleteSeries(broker, symbol, res) {
        const bc = root.TVBarCache;
        const key = bc?.makeSeriesKey ? bc.makeSeriesKey(broker, symbol, res) : `${String(broker || '').toUpperCase()}:${String(symbol || '').toUpperCase()}::${res}`;
        if (bc?.deleteSeries) await bc.deleteSeries(broker, symbol, res).catch(() => {});
        if (root.TVPartitionStore?.deleteSeries) await root.TVPartitionStore.deleteSeries(key).catch(() => {});
        try { root.dispatchEvent?.(new CustomEvent('tv_bar_cache_updated', { detail: { broker, symbol, res, deleted: true } })); } catch (_) {}
        return true;
    }

    async function cleanLegacyDerived(opts = {}) {
        const all = await listUnifiedSeries();
        const filt = all.filter((x) => !isBaseTF(x.res) && (!opts.broker || x.broker === String(opts.broker).toUpperCase()) && (!opts.symbol || x.symbol === String(opts.symbol).toUpperCase()));
        for (const t of filt) await deleteSeries(t.broker, t.symbol, t.res);
        return filt.length;
    }

    async function purgeNonBaseSeries() {
        return cleanLegacyDerived({});
    }

    async function migrateToV3(broker, symbol, res, opts = {}) {
        if (!root.TVPartitionStore?.migrateLegacySeries) return { ok: false, error: 'Partition store unavailable' };
        const out = await root.TVPartitionStore.migrateLegacySeries(broker, symbol, res, opts);
        try { root.dispatchEvent?.(new CustomEvent('tv_bar_cache_updated', { detail: { broker, symbol, res, migrated: Boolean(out?.ok) } })); } catch (_) {}
        return out;
    }

    async function pruneExpired(nowMs = Date.now()) {
        return root.TVBarCache?.pruneStaleCaches ? await root.TVBarCache.pruneStaleCaches(nowMs) : { removed: 0, trimmedSeconds: 0 };
    }

    async function flushAll() {
        if (root.TVBarCache?.clearAllCaches) await root.TVBarCache.clearAllCaches();
        const ps = root.TVPartitionStore;
        if (ps?.listManifests && ps?.deleteSeries) {
            for (const m of await ps.listManifests().catch(() => [])) {
                if (m?.key) await ps.deleteSeries(m.key).catch(() => {});
            }
        }
        try { root.dispatchEvent?.(new CustomEvent('tv_bar_cache_updated', { detail: { flushed: true } })); } catch (_) {}
        return true;
    }

    const api = { isBaseTF, policyForRes, friendlyBrokerName, findMt5AccId, listUnifiedSeries, fillGaps, verifyPartitionRangeMeta, deleteSeries, cleanLegacyDerived, purgeNonBaseSeries, migrateToV3, pruneExpired, flushAll };
    if (root) root.TVCacheHub = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
