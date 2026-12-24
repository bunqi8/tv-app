/* Centralized DB Cache & Partition Management Hub (`window.TVCacheHub`).
 * Single source of truth used by Dataset Timing modal, Cache Manager UI, Strategy
 * Range Cache Bar, and Flight Recorder — eliminates duplicate fill/delete/policy code. */
(function (root) {
    'use strict';

    function isBaseTF(res) {
        if (root.TVPartitionPlan?.normalizeBaseRes) return Boolean(root.TVPartitionPlan.normalizeBaseRes(res));
        const raw = String(res || '').trim();
        if (raw === '1M' || /^(1MO|1MN|MN1|MN|MONTH|MONTHLY)$/i.test(raw)) return false;
        const u = raw.replace(/^(\d+)\s*m$/, '$1').toUpperCase();
        return u === '1' || u === 'D' || u === '1D' || u === '5S' || u === '1S' || /^\d*T$/.test(u);
    }

    function policyForRes(res) {
        return root.TVPartitionPlan?.policyForRes ? root.TVPartitionPlan.policyForRes(res) : null;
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
            const engine = sum && sum.partCount > 0 ? 'v3' : (hasDelta ? 'v2+delta' : 'v2');
            const minCandidates = [it.earliestMs, sum?.minMs, it.spanStartSec ? it.spanStartSec * 1000 : 0].filter((v) => Number(v) > 0);
            const effStartSec = minCandidates.length ? Math.floor(Math.min(...minCandidates) / 1000) : Number(it.spanStartSec || 0);
            const effEndMs = Math.max(Number(it.latestMs || 0), Number(sum?.maxMs || 0), Number(it.spanEndSec || 0) * 1000);
            const effEndSec = effEndMs > 0 ? Math.ceil(effEndMs / 1000) : Number(it.spanEndSec || 0);
            return {
                ...it,
                spanStartSec: effStartSec,
                spanEndSec: effEndSec,
                engine,
                v3: sum,
                storage: sum?.storage || 'idb',
                policy: sum?.policy || policyForRes(it.res)?.mode || 'legacy',
                policyLabel: policyForRes(it.res)?.label || 'Legacy Derived',
            };
        });

        // Include v3-only series (e.g. synced directly into OPFS without a legacy v2 monolith)
        for (const [key, man] of manByKey.entries()) {
            if (seen.has(key)) continue;
            const sum = ps?.summarizeManifest ? ps.summarizeManifest(man) : null;
            if (!sum || !sum.partCount) continue;
            const pol = policyForRes(man.res);
            merged.push({
                key,
                broker: String(man.broker || '').toUpperCase(),
                symbol: String(man.symbol || '').toUpperCase(),
                res: String(man.res || '1'),
                tier: String(man.tier || pol?.tier || 'intraday'),
                barCount: sum.bars,
                deltaBars: 0,
                deltaBytes: 0,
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

    async function migrateToV3(broker, symbol, res, opts = {}) {
        if (!root.TVPartitionStore?.migrateLegacySeries) return { ok: false, error: 'Partition store unavailable' };
        const out = await root.TVPartitionStore.migrateLegacySeries(broker, symbol, res, opts);
        try { root.dispatchEvent?.(new CustomEvent('tv_bar_cache_updated', { detail: { broker, symbol, res, migrated: Boolean(out?.ok) } })); } catch (_) {}
        return out;
    }

    async function pruneExpired(nowMs = Date.now()) {
        const out = root.TVBarCache?.pruneStaleCaches ? await root.TVBarCache.pruneStaleCaches(nowMs) : { removed: 0, trimmedSeconds: 0 };
        return out;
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

    const api = { isBaseTF, policyForRes, findMt5AccId, listUnifiedSeries, fillGaps, deleteSeries, cleanLegacyDerived, migrateToV3, pruneExpired, flushAll };
    if (root) root.TVCacheHub = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
