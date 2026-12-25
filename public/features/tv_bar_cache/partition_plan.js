/* Pure Content-Addressed Partition Planner (`window.TVPartitionPlan`).
 * Zero DOM / `<head>` bytes; mirrors `mt5-bridge-server/partition_export.py` 1:1.
 * Exact strict 3-TF partition rules (ALL other TFs including 1S/1T/2m-4H/W/M strictly rejected):
 *   - 5S (5s seconds) : monthly_2m     (`YYYY-MM`, prev full month + active current month; 3rd pruned instantly)
 *   - 1 / 1m          : yearly         (`YYYY`, UTC half-open; closed years sealed)
 *   - D / 1D          : single_forever (`all`, never expires) */
(function (root) {
    'use strict';

    const SCHEMA_VER = 3;
    const DAY_MS = 86400000;
    const ROLLING_30D_MS = 30 * DAY_MS;

    function normalizeBaseRes(res) {
        const raw = String(res || '').trim();
        if (!raw) return '';
        // Preserve case so '1M' (Month, derived) is rejected while '1m' (minute) maps to '1'
        if (raw === '1M' || /^(1MO|1MN|MN1|MN|MONTH|MONTHLY)$/i.test(raw)) return '';
        if (/^(1\s*m|M1|1)$/i.test(raw)) return '1';
        if (/^(1D|D1|D|DAY|DAILY)$/i.test(raw)) return 'D';
        if (/^(5\s*s|S5)$/i.test(raw)) return '5S';
        return '';
    }

    function currentAndPrevYm(nowMs = Date.now()) {
        const d = new Date(Number(nowMs || Date.now()));
        const y = d.getUTCFullYear();
        const m = d.getUTCMonth() + 1;
        const curYm = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
        const py = m === 1 ? y - 1 : y;
        const pm = m === 1 ? 12 : m - 1;
        const prevYm = `${String(py).padStart(4, '0')}-${String(pm).padStart(2, '0')}`;
        return { curYm, prevYm };
    }

    function policyForRes(res) {
        const r = normalizeBaseRes(res);
        if (!r) return null;
        if (r.endsWith('T')) return { res: r, tier: 'ticks', mode: 'daily', retentionMs: ROLLING_30D_MS, label: 'Daily (30d TTL)' };
        if (r.endsWith('S')) return { res: r, tier: 'seconds', mode: 'monthly_2m', retentionMs: 0, label: 'Monthly (Prev + Active)' };
        if (r === 'D') return { res: r, tier: 'daily', mode: 'single_forever', retentionMs: 0, label: 'Single File (Forever)' };
        return { res: r, tier: 'intraday', mode: 'yearly', retentionMs: 0, label: 'Yearly (Sealed)' };
    }

    function partitionIdForMs(res, ms) {
        const pol = policyForRes(res);
        if (!pol) return '';
        const t = Number(ms || 0);
        if (pol.mode === 'single_forever') return 'all';
        const d = new Date(t);
        if (pol.mode === 'monthly_2m') return `${String(d.getUTCFullYear()).padStart(4, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
        if (pol.mode === 'yearly') return String(d.getUTCFullYear()).padStart(4, '0');
        return d.toISOString().slice(0, 10); // YYYY-MM-DD
    }

    function partitionBoundsMs(res, partId, nowMs = Date.now()) {
        const pol = policyForRes(res);
        if (!pol) return null;
        const pid = String(partId || '').trim();
        if (pol.mode === 'single_forever') return { startMs: 0, endMs: Math.max(1, Number(nowMs || Date.now())) };
        if (pol.mode === 'monthly_2m') {
            const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(pid);
            if (!m) return null;
            const yr = Number(m[1]), mo = Number(m[2]) - 1;
            const startMs = Date.UTC(yr, mo, 1, 0, 0, 0, 0);
            const endMs = Date.UTC(yr, mo + 1, 1, 0, 0, 0, 0);
            return { startMs, endMs };
        }
        if (pol.mode === 'yearly') {
            if (!/^\d{4}$/.test(pid)) return null;
            const yr = Number(pid);
            return { startMs: Date.UTC(yr, 0, 1, 0, 0, 0, 0), endMs: Date.UTC(yr + 1, 0, 1, 0, 0, 0, 0) };
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(pid)) return null;
        const startMs = Date.parse(`${pid}T00:00:00.000Z`);
        return Number.isFinite(startMs) ? { startMs, endMs: startMs + DAY_MS } : null;
    }

    function listPartitionsForRange(res, fromMs, toMs, nowMs = Date.now()) {
        const pol = policyForRes(res);
        if (!pol) return [];
        if (pol.mode === 'single_forever') return ['all'];
        if (pol.mode === 'monthly_2m') {
            const { curYm, prevYm } = currentAndPrevYm(nowMs);
            return prevYm < curYm ? [prevYm, curYm] : [curYm];
        }
        const lo = Math.max(0, Number(fromMs || 0));
        const hi = Math.max(lo, Number(toMs || nowMs));
        if (pol.mode === 'yearly') {
            const y0 = new Date(lo).getUTCFullYear();
            const y1 = new Date(hi).getUTCFullYear();
            const out = [];
            for (let y = y0; y <= y1; y++) out.push(String(y).padStart(4, '0'));
            return out;
        }
        // daily ticks
        const effLo = Math.max(lo, Math.max(0, Number(nowMs) - ROLLING_30D_MS));
        const d0 = Math.floor(effLo / DAY_MS) * DAY_MS;
        const d1 = Math.floor(hi / DAY_MS) * DAY_MS;
        const out = [];
        for (let t = d0; t <= d1; t += DAY_MS) out.push(new Date(t).toISOString().slice(0, 10));
        return out;
    }

    function splitBarsByPartition(res, bars, nowMs = Date.now()) {
        const pol = policyForRes(res);
        if (!pol || !Array.isArray(bars) || !bars.length) return new Map();
        const prevYm = pol.mode === 'monthly_2m' ? currentAndPrevYm(nowMs).prevYm : '';
        const buckets = new Map();
        for (let i = 0; i < bars.length; i++) {
            const b = bars[i];
            if (!b) continue;
            const t = Number(b.time);
            if (!Number.isFinite(t) || t <= 0) continue;
            const pid = partitionIdForMs(pol.res, t);
            if (!pid) continue;
            if (prevYm && pid < prevYm) continue;
            let list = buckets.get(pid);
            if (!list) { list = []; buckets.set(pid, list); }
            list.push(b);
        }
        return buckets;
    }

    function isPartitionSealed(res, partId, nowMs = Date.now(), gapCount = 0, complete = true) {
        const pol = policyForRes(res);
        if (!pol || !complete || Number(gapCount || 0) > 0) return false;
        if (pol.mode === 'single_forever') return false;
        const b = partitionBoundsMs(res, partId, nowMs);
        if (!b) return false;
        const graceMs = pol.mode === 'yearly' ? DAY_MS : 2 * 3600000;
        return Number(nowMs) >= b.endMs + graceMs;
    }

    function detectPriceScale(bars) {
        if (!Array.isArray(bars) || !bars.length) return 0;
        const scales = [1, 10, 100, 1000, 10000, 100000, 1000000];
        for (const scale of scales) {
            let ok = true;
            for (let i = 0; i < bars.length; i++) {
                const b = bars[i];
                for (const k of ['open', 'high', 'low', 'close']) {
                    const v = Number(b[k]);
                    if (!Number.isFinite(v)) return 0;
                    const sv = v * scale;
                    if (Math.abs(sv) > 4e15 || Math.abs(sv - Math.round(sv)) > 1e-5) { ok = false; break; }
                }
                if (!ok) break;
            }
            if (ok) return scale;
        }
        return 0;
    }

    function classifyPartitionResolution(res, partId, p) {
        const r = normalizeBaseRes(res);
        const bars = Number(p?.bars || 0);
        if (!r || bars <= 0) return '';
        if (r === 'D') return '1D';
        if (r.endsWith('T')) return '1T';
        if (r.endsWith('S')) return r;
        // For yearly 1m partitions, infer real broker resolution from bar count
        if (bars >= 100000) return '1m';
        if (bars >= 10000) return '15m';
        if (bars >= 1000) return '1h';
        return '1D';
    }

    function safeDirToken(raw) {
        return String(raw || '').replace(/[^A-Za-z0-9._\-@]+/g, '_').replace(/^_+|_+$/g, '') || 'default';
    }

    const api = {
        SCHEMA_VER, DAY_MS, ROLLING_30D_MS,
        normalizeBaseRes, currentAndPrevYm, policyForRes, partitionIdForMs, partitionBoundsMs,
        listPartitionsForRange, splitBarsByPartition, isPartitionSealed,
        classifyPartitionResolution, detectPriceScale, safeDirToken,
    };
    if (root) root.TVPartitionPlan = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
