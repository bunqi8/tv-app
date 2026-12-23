/**
 * Pure Math & Interval-Index for Universal Trade Chain Overlay (`window.TVChainOverlayMath`)
 * ------------------------------------------------------------------------------------------
 * Zero DOM / chart globals so it runs directly under `node --test`.
 * Converts strategy `openChains` + `closedChains` (up to 60K+ chains) into a compact,
 * ascending-sorted index with `prefixMaxEndMs[]` so viewport queries run in
 * `O(log N + visible)` with greedy non-overlapping swimlane assignment.
 */
(function (root) {
    'use strict';

    const LANE_COLORS = Object.freeze(['#059669', '#2563eb', '#7c3aed', '#d97706', '#0d9488', '#db2777']);
    const DEFAULT_MAX_LANES = 6;
    const DEFAULT_MAX_DRAW = 240;

    function normTsMs(v) {
        const n = Number(v || 0);
        if (!Number.isFinite(n) || !(n > 0)) return 0;
        return n < 1e11 ? Math.floor(n * 1000) : Math.floor(n);
    }

    function pickLod(pxPerBar) {
        const p = Number(pxPerBar || 0);
        if (p > 0 && p < 3) return 'far';
        if (p >= 10) return 'detail';
        return 'normal';
    }

    function extractLegs(chain, fallbackEndMs) {
        const entries = Array.isArray(chain.entries) ? chain.entries : [];
        const exits = Array.isArray(chain.exits) ? chain.exits : [];
        const rawLegs = Array.isArray(chain.legs) ? chain.legs : [];
        const out = [];
        const dir = String(chain.direction || 'LONG').toUpperCase() === 'SHORT' ? -1 : 1;

        if (rawLegs.length) {
            let pending = null;
            let seq = 0;
            for (let i = 0; i < rawLegs.length; i++) {
                const lg = rawLegs[i];
                if (!lg) continue;
                const act = String(lg.action || '').toUpperCase();
                const isEntry = dir > 0 ? act === 'BUY' : act === 'SELL';
                const tMs = normTsMs(lg.time);
                const px = Number(lg.price || 0);
                if (isEntry) {
                    if (pending) {
                        out.push({ n: pending.n, etMs: pending.etMs, ep: pending.ep, xtMs: tMs || pending.etMs, xp: px || pending.ep, pnl: 0, open: false, tag: pending.tag });
                    }
                    pending = { n: ++seq, etMs: tMs, ep: px, tag: String(lg.tag || 'entry') };
                } else if (pending) {
                    out.push({ n: pending.n, etMs: pending.etMs, ep: pending.ep, xtMs: tMs || fallbackEndMs || pending.etMs, xp: px || pending.ep, pnl: Number(lg.pnl || 0), open: false, tag: String(lg.tag || 'exit') });
                    pending = null;
                }
            }
            if (pending) {
                const markPx = Number(chain.markPrice || pending.ep || 0);
                out.push({ n: pending.n, etMs: pending.etMs, ep: pending.ep, xtMs: fallbackEndMs || pending.etMs, xp: markPx, pnl: Number(chain.unrealizedPnL || 0), open: true, tag: 'Live' });
            }
            return out;
        }

        const nPairs = Math.max(entries.length, exits.length);
        for (let i = 0; i < nPairs; i++) {
            const e = entries[i];
            const x = exits[i];
            if (!e) continue;
            const etMs = normTsMs(e.time);
            const ep = Number(e.price || 0);
            if (x) {
                out.push({ n: i + 1, etMs, ep, xtMs: normTsMs(x.time) || etMs, xp: Number(x.price || ep), pnl: Number(x.pnl || 0), open: false, tag: String(x.tag || 'exit') });
            } else {
                out.push({ n: i + 1, etMs, ep, xtMs: fallbackEndMs || etMs, xp: Number(chain.markPrice || ep), pnl: Number(chain.unrealizedPnL || 0), open: true, tag: 'Live' });
            }
        }
        return out;
    }

    function inferOutcome(ch) {
        if (ch.status === 'OPEN') return 'OPEN';
        const lastExit = (Array.isArray(ch.exits) && ch.exits.length) ? ch.exits[ch.exits.length - 1] : null;
        const tag = String(ch.outcomeTag || (lastExit && lastExit.tag) || '').toUpperCase();
        if (tag.includes('BE')) return 'BE';
        if (tag.includes('TP')) return 'TP';
        if (tag.includes('SL')) return 'SL';
        const pnl = Number(ch.netPnL || 0);
        if (ch.beMoved && Math.abs(pnl) < 0.01) return 'BE';
        if (pnl > 0) return 'TP';
        if (pnl < 0) return 'SL';
        return 'CLOSED';
    }

    function getChainStatusInfo(ch, curSym = '$') {
        if (!ch) return { code: 'CLOSED', short: 'CLOSED', label: 'CLOSED', color: '#64748b' };
        const pTxt = fmtMoney(ch.pnl, curSym);
        if (ch.isOpen) {
            if (ch.outcome === 'WAIT') return { code: 'WAIT', short: 'WAITING', label: `WAITING · ${pTxt}`, color: '#d97706' };
            return { code: 'OPEN', short: 'RUNNING', label: `RUNNING · ${pTxt}`, color: '#2563eb' };
        }
        if (ch.outcome === 'BE') return { code: 'BE', short: 'BE HIT', label: `BE HIT · ${pTxt}`, color: '#d97706' };
        if (ch.outcome === 'TP') return { code: 'TP', short: 'TP HIT', label: `TP HIT · ${pTxt}`, color: '#059669' };
        if (ch.outcome === 'SL') return { code: 'SL', short: 'SL HIT', label: `SL HIT · ${pTxt}`, color: '#dc2626' };
        return { code: 'CLOSED', short: 'CLOSED', label: `CLOSED · ${pTxt}`, color: '#64748b' };
    }

    /**
     * Computes a smooth target price range that frames a focused trade chain cleanly:
     *   - Zooms OUT when SL/TP/BE are clipped or hidden behind top HUD / bottom rails+strip.
     *   - Zooms IN when the chart is zoomed far out so the trade isn't squished into a pancake.
     *   - Leaves the range untouched when the chain is already nicely framed.
     */
    function sampleVisibleLegs(legs, maxCount = 60) {
        if (!Array.isArray(legs)) return [];
        const cap = Math.max(2, Math.floor(Number(maxCount) || 60));
        if (legs.length <= cap) return legs;
        const out = [];
        const step = (legs.length - 1) / (cap - 1);
        let prevIdx = -1;
        for (let i = 0; i < cap; i++) {
            const idx = i === cap - 1 ? legs.length - 1 : Math.round(i * step);
            if (idx > prevIdx) { out.push(legs[idx]); prevIdx = idx; }
        }
        return out;
    }

    function computeChainPriceRange(base, chainPrices, layout = {}) {
        if (!base || !Number.isFinite(base.from) || !Number.isFinite(base.to) || base.to <= base.from) return { changed: false, reason: 'invalid' };
        let valid = (Array.isArray(chainPrices) ? chainPrices : []).filter((v) => Number.isFinite(v) && v > 0);
        if (valid.length > 2) {
            const sorted = valid.slice().sort((a, b) => a - b);
            const med = sorted[sorted.length >> 1];
            if (med > 0) valid = valid.filter((p) => p >= med / 25 && p <= med * 25);
        }
        if (!valid.length) return { changed: false, reason: 'empty' };
        const chLo = Math.min(...valid);
        const chHi = Math.max(...valid);
        const baseSpan = Math.max(1e-6, base.to - base.from);
        const chSpan = Math.max(baseSpan * 0.005, chHi - chLo);
        const paneH = Math.max(180, Number(layout.paneH || 520));
        const railH = Math.max(24, Number(layout.railH || 66));
        const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
        const botFrac = Number.isFinite(layout.botFrac) ? layout.botFrac : clamp((railH + 40) / paneH, 0.16, 0.36);
        const topFrac = Number.isFinite(layout.topFrac) ? layout.topFrac : clamp(50 / paneH, 0.10, 0.20);
        const availFrac = Math.max(0.36, 1 - topFrac - botFrac);

        const clippedBot = chLo < (base.from + baseSpan * botFrac);
        const clippedTop = chHi > (base.to - baseSpan * topFrac);
        const tooZoomedOut = (chHi > chLo) && (chSpan < baseSpan * (availFrac * 0.34));
        if (!clippedBot && !clippedTop && !tooZoomedOut) {
            return { changed: false, from: base.from, to: base.to, reason: 'already_framed' };
        }
        // Zoom directly onto the trade when zoomed far out OR when base is huge compared to the chain
        const focusOnly = tooZoomedOut || (baseSpan > chSpan * 2.5);
        const uLo = focusOnly ? chLo : Math.min(base.from, chLo);
        const uHi = focusOnly ? chHi : Math.max(base.to, chHi);
        const uSpan = Math.max(1e-6, uHi - uLo);
        const fillRatio = focusOnly ? 0.80 : 1.0;
        const targetSpan = uSpan / Math.max(0.28, availFrac * fillRatio);
        const extraHalf = (targetSpan * availFrac - uSpan) * 0.5;
        const wantLo = uLo - extraHalf - targetSpan * botFrac;
        const wantHi = wantLo + targetSpan;
        if (!Number.isFinite(wantLo) || !Number.isFinite(wantHi) || wantHi <= wantLo) {
            return { changed: false, reason: 'invalid_target' };
        }
        return { changed: true, from: wantLo, to: wantHi, reason: tooZoomedOut ? 'zoom_in' : 'zoom_out' };
    }

    function buildChainIndex(simResult, opts = {}) {
        const closed = (simResult && Array.isArray(simResult.closedChains)) ? simResult.closedChains : [];
        const open = (simResult && Array.isArray(simResult.openChains)) ? simResult.openChains : [];
        const maxLanes = Math.max(1, Math.min(8, Math.floor(Number(opts.maxLanes || DEFAULT_MAX_LANES))));
        const nowMs = Number(opts.nowMs || 0);
        const total = closed.length + open.length;
        if (!total) return { items: [], prefixMaxEndMs: [], lanesUsed: 0, maxStartMs: 0, count: 0 };

        const items = [];
        const pushChain = (c, isOpen) => {
            if (!c) return;
            const sMs = normTsMs(c.startTime || (c.entries && c.entries[0] && c.entries[0].time));
            if (!(sMs > 0)) return;
            const rawEnd = isOpen ? Math.max(sMs, nowMs || normTsMs(c.endTime) || sMs) : Math.max(sMs, normTsMs(c.endTime) || sMs);
            const outcome = isOpen ? (c.waitingReentry || !(Number(c.openQty) > 0) && Array.isArray(c.exits) && c.exits.length > 0 ? 'WAIT' : 'OPEN') : inferOutcome(c);
            const realizedPnl = Number(c.netPnL || 0);
            const openPnl = isOpen ? Number(c.unrealizedPnL || 0) : 0;
            const pnl = isOpen ? (realizedPnl + openPnl) : realizedPnl;
            const legs = extractLegs(c, rawEnd);
            const eMs = legs.length ? Math.max(rawEnd, legs[legs.length - 1].xtMs || rawEnd) : rawEnd;
            const idStr = String(c.chainId || c.chainNumber || items.length + 1);
            const numVal = Number(c.chainNumber || 0);
            items.push({
                id: idStr,
                key: `${idStr}#${numVal || sMs}`,
                num: numVal,
                dir: String(c.direction || 'LONG').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG',
                startMs: sMs,
                endMs: eMs,
                sl: Number(c.sl || 0),
                tp: Number(c.tp || 0),
                origTp: Number(c.origTp || 0),
                beTrigger: Number(c.beTrigger || 0),
                beMoved: Boolean(c.beMoved),
                pnl: Number.isFinite(pnl) ? pnl : 0,
                realizedPnl: Number.isFinite(realizedPnl) ? realizedPnl : 0,
                openPnl: Number.isFinite(openPnl) ? openPnl : 0,
                rawGrossPnL: Number.isFinite(Number(c.rawGrossPnL)) ? Number(c.rawGrossPnL) : (Number.isFinite(pnl) ? pnl : 0),
                spreadCost: Number(c.spreadCost || 0),
                slippageCost: Number(c.slippageCost || 0),
                commissionTotal: Number(c.commissionTotal || 0),
                swapTotal: Number(c.swapTotal || 0),
                swapNights: Number(c.swapNights || 0),
                feesTotal: Number(c.feesTotal || (Number(c.spreadCost || 0) + Number(c.slippageCost || 0) + Number(c.commissionTotal || 0) + Number(c.swapTotal || 0))),
                retPct: Number(isOpen ? (Number(c.returnPct || 0) + Number(c.unrealizedReturnPct || 0)) : (c.returnPct || 0)),
                outcome,
                isOpen,
                pivotMs: normTsMs(c.pivotTime || c.setupMs || 0),
                events: Array.isArray(c.events) && c.events.length ? c.events : null,
                legs,
                lane: 0,
                color: '#059669',
            });
        };

        for (let i = 0; i < closed.length; i++) pushChain(closed[i], false);
        for (let i = 0; i < open.length; i++) pushChain(open[i], true);
        items.sort((a, b) => (a.startMs - b.startMs) || (a.endMs - b.endMs));

        // Greedy interval-packing swimlanes + monotonic prefixMaxEndMs for O(log N + visible) queries
        const laneEnds = [];
        const prefixMaxEndMs = new Float64Array(items.length);
        let maxEnd = 0;
        let maxLanesUsed = 1;
        for (let i = 0; i < items.length; i++) {
            const it = items[i];
            let lane = -1;
            for (let ln = 0; ln < laneEnds.length; ln++) {
                if (laneEnds[ln] < it.startMs) { lane = ln; break; }
            }
            if (lane < 0) {
                if (laneEnds.length < maxLanes) {
                    lane = laneEnds.length;
                    laneEnds.push(it.endMs);
                } else {
                    // Recycle earliest-ending lane when overlap exceeds maxLanes
                    let bestLn = 0;
                    for (let ln = 1; ln < laneEnds.length; ln++) if (laneEnds[ln] < laneEnds[bestLn]) bestLn = ln;
                    lane = bestLn;
                    laneEnds[lane] = Math.max(laneEnds[lane], it.endMs);
                }
            } else {
                laneEnds[lane] = it.endMs;
            }
            it.lane = lane;
            if (lane + 1 > maxLanesUsed) maxLanesUsed = lane + 1;
            it.color = it.outcome === 'SL' ? '#dc2626' : (it.outcome === 'CLOSED' ? '#64748b' : LANE_COLORS[lane % LANE_COLORS.length]);
            if (it.endMs > maxEnd) maxEnd = it.endMs;
            prefixMaxEndMs[i] = maxEnd;
        }
        return { items, prefixMaxEndMs, lanesUsed: Math.min(maxLanes, maxLanesUsed), maxStartMs: items.length ? items[items.length - 1].startMs : 0, count: items.length };
    }

    function queryVisibleChains(index, visFromMs, visToMs, maxDraw = DEFAULT_MAX_DRAW) {
        if (!index || !index.items || !index.items.length) return { items: [], overflow: false, totalMatched: 0 };
        const items = index.items;
        const pref = index.prefixMaxEndMs;
        const from = Number(visFromMs || 0);
        const to = Number(visToMs || Infinity);
        // Binary search first index where prefixMaxEndMs[i] >= from
        let lo = 0, hi = items.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (pref[mid] < from) lo = mid + 1;
            else hi = mid;
        }
        const matched = [];
        for (let i = lo; i < items.length; i++) {
            const it = items[i];
            if (it.startMs > to) break;
            if (it.endMs >= from) matched.push(it);
        }
        const lim = Math.max(10, Math.floor(Number(maxDraw || DEFAULT_MAX_DRAW)));
        if (matched.length <= lim) return { items: matched, overflow: false, totalMatched: matched.length };
        // Keep newest chains when viewport zooms extremely far out
        return { items: matched.slice(matched.length - lim), overflow: true, totalMatched: matched.length };
    }

    function findChainsAtTime(index, tMs, maxOut = 12) {
        if (!index || !index.items || !index.items.length) return [];
        const t = normTsMs(tMs);
        if (!(t > 0)) return [];
        const q = queryVisibleChains(index, t, t, 200);
        const out = q.items.filter((it) => it.startMs <= t && it.endMs >= t);
        if (out.length <= maxOut) return out;
        return out.slice(out.length - maxOut);
    }

    function formatDuration(ms) {
        const sec = Math.max(0, Math.floor(Number(ms || 0) / 1000));
        if (sec < 60) return `${sec}s`;
        const mins = Math.floor(sec / 60);
        if (mins < 60) return `${mins}m`;
        const hrs = Math.floor(mins / 60);
        const remM = mins % 60;
        if (hrs < 48) return remM ? `${hrs}h ${remM}m` : `${hrs}h`;
        const days = Math.floor(hrs / 24);
        const remH = hrs % 24;
        return remH ? `${days}d ${remH}h` : `${days}d`;
    }

    function formatShortTs(ms) {
        const t = normTsMs(ms);
        if (!(t > 0)) return '—';
        try {
            const d = new Date(t);
            const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
            const hh = String(d.getUTCHours()).padStart(2, '0');
            const mm = String(d.getUTCMinutes()).padStart(2, '0');
            return `${d.getUTCDate()} ${mon} ${hh}:${mm}`;
        } catch (_) { return '—'; }
    }

    function fmtMoney(v, curSym = '$') {
        const n = Number(v || 0);
        return `${n >= 0 ? (n > 0 ? '+' : '') : '−'}${curSym}${Math.abs(n).toFixed(2)}`;
    }

    function fmtPts(v) {
        const d = Math.abs(Number(v || 0));
        if (!Number.isFinite(d)) return '0';
        if (d >= 100) return d.toFixed(1);
        if (d >= 1) return d.toFixed(2);
        if (d >= 0.01) return d.toFixed(4);
        return d.toFixed(5);
    }

    function computeRiskReward(ch) {
        if (!ch) return { entryPx: 0, slDist: 0, slPct: 0, tpDist: 0, tpPct: 0, origTpDist: 0, rr: null, origRr: null, slDistTxt: '', slPctTxt: '', tpDistTxt: '', tpPctTxt: '', origTpDistTxt: '', rrTxt: '', origRrTxt: '' };
        const firstLeg = Array.isArray(ch.legs) && ch.legs[0] ? ch.legs[0] : null;
        const entryPx = Number((firstLeg && firstLeg.ep) || 0);
        const sl = Number(ch.sl || 0);
        const tp = Number(ch.tp || 0);
        const origTp = Number(ch.origTp || 0);
        const isShort = ch.dir === 'SHORT';
        const hasSl = entryPx > 0 && sl > 0;
        const hasTp = entryPx > 0 && tp > 0;
        const slDist = hasSl ? Math.abs(entryPx - sl) : 0;
        const tpDist = hasTp ? Math.abs(tp - entryPx) : 0;
        const origTpDist = (entryPx > 0 && origTp > 0) ? Math.abs(origTp - entryPx) : 0;
        const slIsProfit = hasSl && (isShort ? sl < entryPx : sl > entryPx);
        const slPct = hasSl ? (slDist / entryPx) * 100 : 0;
        const tpPct = hasTp ? (tpDist / entryPx) * 100 : 0;
        const rr = (hasSl && hasTp && slDist > 1e-9 && !slIsProfit) ? (tpDist / slDist) : null;
        const origRr = (hasSl && origTp > 0 && slDist > 1e-9 && !slIsProfit) ? (origTpDist / slDist) : null;
        const slDistTxt = hasSl ? `${slIsProfit ? '+' : '−'}${fmtPts(slDist)}` : '';
        const tpDistTxt = hasTp ? `${tpDist < 1e-6 ? '±0' : `+${fmtPts(tpDist)}`}` : '';
        const rrTxt = ch.beMoved ? 'BE' : (rr != null ? `1:${rr.toFixed(2)}` : '');
        const origRrTxt = (ch.beMoved && origRr != null) ? `1:${origRr.toFixed(2)}` : '';
        return {
            entryPx, slDist, slPct, tpDist, tpPct, origTpDist, rr, origRr,
            slDistTxt, slPctTxt: hasSl ? `${slPct.toFixed(2)}%` : '',
            tpDistTxt, tpPctTxt: hasTp ? `${tpPct.toFixed(2)}%` : '',
            origTpDistTxt: origTpDist > 0 ? `+${fmtPts(origTpDist)}` : '',
            rrTxt, origRrTxt,
        };
    }

    function formatChainChip(ch, curSym = '$', opts = {}) {
        if (!ch) return '';
        const lTag = ch.legs.length > 1 ? `${ch.legs.length}L ` : '';
        const cTag = `C${ch.lane + 1} `;
        const idTag = opts && opts.withId ? `${ch.id} · ` : '';
        return `${cTag}${idTag}${lTag}${fmtMoney(ch.pnl, curSym)}`;
    }

    function buildChainPoints(ch, curSym = '$', maxLegs = 24) {
        if (!ch) return [];
        const pts = [];
        const isShort = ch.dir === 'SHORT';
        const sideWord = isShort ? 'SHORT' : 'LONG';
        const drawLegs = sampleVisibleLegs(ch.legs, maxLegs);
        const legTotal = Array.isArray(ch.legs) ? ch.legs.length : 0;
        if (ch.pivotMs > 0) {
            const firstPx = drawLegs[0] ? Number(drawLegs[0].ep || 0) : 0;
            pts.push({
                kind: 'SETUP', glyph: '+', color: '#3b82f6', timeMs: ch.pivotMs, price: firstPx, idle: false,
                title: 'SETUP', role: 'Confirmed setup · no trade entered yet',
                detail: `+ Setup (${formatShortTs(ch.pivotMs)}) · no position opened`, pnlTxt: '', tag: 'SETUP',
            });
        }
        const evList = Array.isArray(ch.events) ? ch.events : [];
        for (let k = 0; k < drawLegs.length; k++) {
            const lg = drawLegs[k];
            if (!lg) continue;
            const ep = Number(lg.ep || 0);
            pts.push({
                kind: isShort ? 'SHORT' : 'LONG', glyph: isShort ? '▼' : '▲',
                color: isShort ? '#ef4444' : '#10b981', timeMs: lg.etMs, price: ep, idle: true,
                title: `${sideWord} ENTRY${legTotal > 1 ? ` E${lg.n}` : ''}`,
                role: lg.n === 1 ? 'Opened chain position' : `Re-entered leg E${lg.n}`,
                detail: `${isShort ? '▼' : '▲'} ${sideWord} @ ${ep.toFixed(2)} · ${lg.n === 1 ? 'Opened chain' : `Leg E${lg.n}`}`,
                pnlTxt: '', tag: String(lg.tag || 'entry'),
            });
        }
        for (let e = 0; e < evList.length; e++) {
            const ev = evList[e];
            if (!ev) continue;
            const evMs = normTsMs(ev.time);
            const evPx = Number(ev.price || ev.beTrigger || ev.tp || 0);
            if (!(evMs > 0) || !(evPx > 0)) continue;
            const isSplit = ev.kind === 'BE_SPLIT';
            const role = isSplit
                ? `Split line moved BE trigger → ${Number(ev.beTrigger || evPx).toFixed(2)} (trade stays open)`
                : (ev.kind === 'BE_SHIFT'
                    ? `Hit ${Number(ev.beTrigger || evPx).toFixed(2)} → TP moved to entry ${Number(ev.tp || 0).toFixed(2)} (waits for exit)`
                    : `Updated TP → ${Number(ev.tp || evPx).toFixed(2)}`);
            pts.push({
                kind: ev.kind || 'BE_SHIFT', glyph: '●', color: '#f59e0b', timeMs: evMs, price: evPx, idle: false,
                title: isSplit ? 'BE TRIG SPLIT' : (ev.kind === 'BE_SHIFT' ? 'BE ARMED (TP→ENTRY)' : 'TP UPDATE'),
                role, detail: `● ${isSplit ? 'BE SPLIT' : 'BE SHIFT'} · ${role}`, pnlTxt: '', tag: String(ev.tag || ev.kind || ''),
            });
        }
        for (let k = 0; k < drawLegs.length; k++) {
            const lg = drawLegs[k];
            if (!lg || lg.open) continue;
            const isFinal = lg.n === legTotal && !ch.isOpen;
            const xp = Number(lg.xp || 0);
            const pTxt = fmtMoney(lg.pnl, curSym);
            if (!isFinal) {
                pts.push({
                    kind: 'LEG_EXIT', glyph: '●', color: '#f59e0b', timeMs: lg.xtMs, price: xp, idle: true,
                    title: `LEG EXIT E${lg.n}`, role: `Closed leg (${lg.tag || 'exit'}) · ${pTxt}`,
                    detail: `● LEG EXIT E${lg.n} @ ${xp.toFixed(2)} · ${pTxt}`, pnlTxt: pTxt, tag: String(lg.tag || 'exit'),
                });
            } else if (ch.outcome === 'SL') {
                pts.push({
                    kind: 'SL', glyph: '✕', color: '#dc2626', timeMs: lg.xtMs, price: xp, idle: true,
                    title: 'SL HIT', role: `Stopped out · closed chain (${pTxt})`,
                    detail: `✕ SL HIT @ ${xp.toFixed(2)} · ${pTxt}`, pnlTxt: pTxt, tag: String(lg.tag || 'SL'),
                });
            } else if (ch.outcome === 'BE') {
                pts.push({
                    kind: 'BE_EXIT', glyph: '●', color: '#d97706', timeMs: lg.xtMs, price: xp, idle: true,
                    title: 'BE / TP EXIT', role: `Exited at breakeven · closed chain (${pTxt})`,
                    detail: `● BE EXIT @ ${xp.toFixed(2)} · ${pTxt}`, pnlTxt: pTxt, tag: String(lg.tag || 'BE'),
                });
            } else if (ch.outcome === 'TP') {
                pts.push({
                    kind: 'TP', glyph: '●', color: '#059669', timeMs: lg.xtMs, price: xp, idle: true,
                    title: 'TP HIT', role: `Target hit · closed chain (${pTxt})`,
                    detail: `● TP HIT @ ${xp.toFixed(2)} · ${pTxt}`, pnlTxt: pTxt, tag: String(lg.tag || 'TP'),
                });
            } else {
                pts.push({
                    kind: 'EXIT', glyph: '●', color: '#64748b', timeMs: lg.xtMs, price: xp, idle: true,
                    title: 'EXIT', role: `Closed chain (${pTxt})`,
                    detail: `● EXIT @ ${xp.toFixed(2)} · ${pTxt}`, pnlTxt: pTxt, tag: String(lg.tag || 'exit'),
                });
            }
        }
        pts.sort((a, b) => a.timeMs - b.timeMs);
        for (let i = 0; i < pts.length; i++) pts[i].idx = i;
        return pts;
    }

    function buildChainCardModel(ch, curSym = '$', selectedPtIdx = -1) {
        if (!ch) return null;
        const isWait = ch.outcome === 'WAIT';
        const endLbl = ch.isOpen ? (isWait ? 'WAIT' : 'LIVE') : formatShortTs(ch.endMs);
        const legs = (ch.legs || []).map((lg) => ({
            n: lg.n,
            open: Boolean(lg.open),
            ep: Number(lg.ep || 0).toFixed(2),
            xp: lg.open ? 'LIVE' : Number(lg.xp || 0).toFixed(2),
            pnlNum: Number(lg.pnl || 0),
            pnlTxt: fmtMoney(lg.pnl, curSym),
            tag: String(lg.tag || (lg.open ? 'Live' : 'exit')),
            etTxt: formatShortTs(lg.etMs),
            xtTxt: lg.open ? 'LIVE' : formatShortTs(lg.xtMs),
        }));
        const stInfo = getChainStatusInfo(ch, curSym);
        const rr = computeRiskReward(ch);
        const evs = Array.isArray(ch.events) ? ch.events : [];
        const beShiftEv = evs.find((e) => e && e.kind === 'BE_SHIFT') || null;
        let beSplitEv = null;
        for (let i = evs.length - 1; i >= 0; i--) if (evs[i]?.kind === 'BE_SPLIT') { beSplitEv = evs[i]; break; }
        const tradeNum = Number.isFinite(Number(ch.rawGrossPnL)) ? Number(ch.rawGrossPnL) : Number(ch.pnl || 0);
        const feesNum = Math.max(0, Number(ch.feesTotal || 0));
        const spNum = Math.max(0, Number(ch.spreadCost || 0));
        const slNum = Math.max(0, Number(ch.slippageCost || 0));
        const cmNum = Math.max(0, Number(ch.commissionTotal || 0));
        const swNum = Number(ch.swapTotal || 0);
        const fmtFee = (v) => (v > 0.0001 ? `−${curSym}${v.toFixed(2)}` : `${curSym}0.00`);
        return {
            key: ch.key || ch.id,
            id: ch.id,
            lane: `C${ch.lane + 1}`,
            dir: ch.dir,
            outcome: ch.outcome,
            statusShort: stInfo.short,
            statusLabel: stInfo.label,
            statusColor: stInfo.color,
            isOpen: Boolean(ch.isOpen),
            color: ch.color,
            pnlNum: ch.pnl,
            pnlTxt: fmtMoney(ch.pnl, curSym),
            tradePnlNum: tradeNum,
            tradePnlTxt: fmtMoney(tradeNum, curSym),
            feesNum,
            feesTxt: fmtFee(feesNum),
            hasFees: feesNum > 0.0001,
            spreadTxt: fmtFee(spNum),
            slippageTxt: fmtFee(slNum),
            commTxt: fmtFee(cmNum),
            swapTxt: swNum === 0 ? `${curSym}0.00` : fmtMoney(-swNum, curSym),
            swapNights: Number(ch.swapNights || 0),
            beHitTxt: beShiftEv ? formatShortTs(beShiftEv.time) : '',
            beSplitTxt: beSplitEv ? formatShortTs(beSplitEv.time) : '',
            retTxt: `${ch.retPct >= 0 ? '+' : ''}${Number(ch.retPct || 0).toFixed(2)}%`,
            realizedTxt: fmtMoney(ch.realizedPnl || 0, curSym),
            liveTxt: isWait ? 'Waiting' : fmtMoney(ch.openPnl || 0, curSym),
            showSplit: Boolean(ch.isOpen && (ch.legs.some((l) => !l.open) || isWait)),
            startTxt: formatShortTs(ch.startMs),
            pivotTxt: ch.pivotMs > 0 ? formatShortTs(ch.pivotMs) : '',
            endTxt: endLbl,
            durTxt: formatDuration(ch.endMs - ch.startMs),
            slTxt: ch.sl > 0 ? ch.sl.toFixed(2) : '—',
            tpTxt: ch.tp > 0 ? ch.tp.toFixed(2) : '—',
            entryTxt: rr.entryPx > 0 ? rr.entryPx.toFixed(2) : '',
            slDistTxt: rr.slDistTxt,
            slPctTxt: rr.slPctTxt,
            tpDistTxt: rr.tpDistTxt,
            tpPctTxt: rr.tpPctTxt,
            rrTxt: rr.rrTxt,
            origRrTxt: rr.origRrTxt,
            beTrigger: Number(ch.beTrigger || 0),
            beTrigTxt: ch.beTrigger > 0 ? ch.beTrigger.toFixed(2) : '',
            beMoved: Boolean(ch.beMoved),
            origTpTxt: ch.origTp > 0 && ch.beMoved ? ch.origTp.toFixed(2) : '',
            origTpDistTxt: rr.origTpDistTxt,
            legCount: ch.legs.length,
            selectedPoint: (() => {
                const idx = Number(selectedPtIdx);
                if (!Number.isFinite(idx) || idx < 0) return null;
                const pt = buildChainPoints(ch, curSym, 60).find((p) => p.idx === idx);
                if (!pt) return null;
                return { idx: pt.idx, kind: pt.kind, glyph: pt.glyph, color: pt.color, title: pt.title, role: pt.role, priceTxt: pt.price > 0 ? pt.price.toFixed(2) : '', timeTxt: formatShortTs(pt.timeMs) };
            })(),
            legs: legs.slice(0, 8),
            moreLegs: Math.max(0, legs.length - 8),
        };
    }

    function formatChainTooltip(ch, curSym = '$') {
        if (!ch) return '';
        const lines = [
            `${ch.id} [C${ch.lane + 1} · ${ch.dir} · ${ch.outcome}]`,
            `Legs: ${ch.legs.length} · Trade: ${fmtMoney(ch.rawGrossPnL ?? ch.pnl, curSym)} · Fees: ${ch.feesTotal > 0 ? `−${curSym}${ch.feesTotal.toFixed(2)}` : `${curSym}0.00`} · Net: ${fmtMoney(ch.pnl, curSym)}`,
        ];
        if (ch.isOpen && (ch.legs.some((l) => !l.open) || ch.outcome === 'WAIT')) {
            lines.push(`Closed: ${fmtMoney(ch.realizedPnl, curSym)} · Live: ${ch.outcome === 'WAIT' ? 'Waiting' : fmtMoney(ch.openPnl, curSym)}`);
        }
        if (ch.sl > 0 || ch.tp > 0) {
            const rr = computeRiskReward(ch);
            const slPart = ch.sl > 0 ? `${ch.sl.toFixed(2)}${rr.slDistTxt ? ` (${rr.slDistTxt} / ${rr.slPctTxt})` : ''}` : '—';
            const tpPart = ch.tp > 0 ? `${ch.tp.toFixed(2)}${rr.tpDistTxt ? ` (${rr.tpDistTxt} / ${rr.tpPctTxt})` : ''}` : '—';
            lines.push(`SL: ${slPart} · TP: ${tpPart}${rr.rrTxt ? ` · R:R ${rr.rrTxt}${rr.origRrTxt ? ` (was ${rr.origRrTxt})` : ''}` : ''}`);
        }
        const shown = ch.legs.slice(0, 6);
        for (let i = 0; i < shown.length; i++) {
            const lg = shown[i];
            lines.push(`E${lg.n}: ${lg.ep.toFixed(2)} → ${lg.open ? 'LIVE' : lg.xp.toFixed(2)} (${fmtMoney(lg.pnl, curSym)} · ${lg.tag})`);
        }
        if (ch.legs.length > 6) lines.push(`… +${ch.legs.length - 6} more leg(s)`);
        return lines.join('\n');
    }

    function clusterIdleMarkers(markers, radiusPx = 11) {
        if (!Array.isArray(markers) || !markers.length) return [];
        const r = Math.max(4, Number(radiusPx || 11));
        const clusters = [];
        for (let i = 0; i < markers.length; i++) {
            const m = markers[i];
            if (!m || !Number.isFinite(m.px) || !Number.isFinite(m.py)) continue;
            let hit = null;
            for (let c = 0; c < clusters.length; c++) {
                const cl = clusters[c];
                if (Math.abs(cl.px - m.px) <= r && Math.abs(cl.py - m.py) <= r) { hit = cl; break; }
            }
            if (hit) {
                const n = hit.items.length;
                hit.px = (hit.px * n + m.px) / (n + 1);
                hit.py = (hit.py * n + m.py) / (n + 1);
                hit.items.push(m);
            } else {
                clusters.push({ px: m.px, py: m.py, items: [m] });
            }
        }
        for (let c = 0; c < clusters.length; c++) {
            const cl = clusters[c];
            cl.items.sort((a, b) => (a.pt.timeMs - b.pt.timeMs) || (a.chKey < b.chKey ? -1 : 1));
            cl.count = cl.items.length;
            cl.primary = cl.items[0];
            cl.sig = cl.items.map((m) => `${m.chKey}@${m.pt.idx}`).join(',');
        }
        return clusters;
    }

    function layoutClusterFan(cluster, maxFan = 3, spacingPx = 14, maxW = 0) {
        if (!cluster || !Array.isArray(cluster.items) || cluster.count < 2 || cluster.count > maxFan) return null;
        const n = cluster.count;
        const step = Math.max(11, Number(spacingPx || 14));
        const bw = (n - 1) * step + 16;
        const bh = 18;
        let cx = Number(cluster.px || 0);
        const cy = Number(cluster.py || 0);
        if (maxW > bw + 4) cx = Math.max(bw * 0.5 + 2, Math.min(maxW - bw * 0.5 - 2, cx));
        const startX = cx - ((n - 1) * step) * 0.5;
        const slots = cluster.items.map((m, i) => ({ m, fx: startX + i * step, fy: cy }));
        return { slots, bx: cx - bw * 0.5, by: cy - bh * 0.5, bw, bh, step };
    }

    function buildClusterChipItems(items, curSym = '$') {
        if (!Array.isArray(items) || !items.length) return [];
        const roleMap = {
            LONG: 'Entry', SHORT: 'Entry', TP: 'TP', SL: 'SL',
            BE_EXIT: 'BE Exit', LEG_EXIT: 'Leg Exit', EXIT: 'Exit',
            SETUP: 'Setup', BE_SPLIT: 'BE Split', BE_SHIFT: 'BE Arm',
        };
        return items.map((m) => {
            const ch = m.ch || {};
            const pt = m.pt || {};
            const dir = ch.dir === 'SHORT' ? 'SELL' : 'BUY';
            const role = roleMap[pt.kind] || pt.title || pt.kind || 'Pt';
            const rawPnl = ch.netPnL !== undefined ? ch.netPnL : ch.pnl;
            const pTxt = Number.isFinite(Number(rawPnl)) ? fmtMoney(Number(rawPnl), curSym) : '';
            const pxTxt = Number(pt.price || 0) > 0 ? Number(pt.price).toFixed(2) : '';
            const tmTxt = pt.timeMs ? formatShortTs(pt.timeMs) : '';
            const outTag = ch.outcome && ch.outcome !== 'OPEN' ? ch.outcome : 'LIVE';
            return {
                chKey: m.chKey,
                ptIdx: pt.idx,
                glyph: pt.glyph || '●',
                color: pt.color || (dir === 'SHORT' ? '#dc2626' : '#059669'),
                label: `${dir} ${role}${pTxt ? ` · ${pTxt}` : ` · ${outTag}`}`,
                title: `${ch.id || m.chKey} · ${dir} ${role}${pxTxt ? ` @ ${pxTxt}` : ''}${tmTxt ? ` · ${tmTxt}` : ''}${pTxt ? ` · ${pTxt} (${outTag})` : ''}`,
            };
        });
    }

    const api = {
        LANE_COLORS,
        DEFAULT_MAX_LANES,
        DEFAULT_MAX_DRAW,
        pickLod,
        buildChainIndex,
        queryVisibleChains,
        findChainsAtTime,
        formatDuration,
        formatShortTs,
        formatChainChip,
        formatChainTooltip,
        buildChainCardModel,
        getChainStatusInfo,
        computeChainPriceRange,
        computeRiskReward,
        sampleVisibleLegs,
        buildChainPoints,
        clusterIdleMarkers,
        layoutClusterFan,
        buildClusterChipItems,
        fmtPts,
    };
    if (root) root.TVChainOverlayMath = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
