/**
 * Universal Chain TP Override (`window.TVChainTpOverride`)
 * --------------------------------------------------------
 * Pure module (zero DOM / `<head>` bytes; runs under `node --test`).
 * Lets ANY strategy run with dynamic strategy levels OR one mutually-exclusive R:R override:
 *   - `Auto`      : strategy code dynamically decides both TP and SL (default, zero change)
 *   - `Manual TP` : SL from strategy; TP = entry ± |entry - SL| * ratio
 *   - `Manual SL` : TP from strategy; SL = entry ∓ |TP - entry| / ratio
 * Re-evaluates real OHLC candles (SL checked before TP, conservative) so P&L, Win Rate,
 * PF, chains, and overlays reflect true manual fills. Both TP and SL cannot be manual together.
 */
(function (root) {
    'use strict';

    const MIN_RR = 0.01;
    const MAX_RR = 50;

    function parseRrValue(raw, fallback = 1) {
        if (raw === null || raw === undefined || raw === '') return fallback;
        let s = String(raw).trim();
        if (s.includes(':')) s = s.split(':').pop().trim();
        const n = Number(s);
        if (!Number.isFinite(n) || !(n > 0)) return fallback;
        return Math.max(MIN_RR, Math.min(MAX_RR, n));
    }

    function normalizeTpPolicy(raw) {
        const r = (raw && typeof raw === 'object') ? raw : {};
        let tpMode = String(r.tpMode || 'auto').trim().toLowerCase() === 'manual' ? 'manual' : 'auto';
        let slMode = String(r.slMode || 'auto').trim().toLowerCase() === 'manual' ? 'manual' : 'auto';
        // Mutual exclusion: TP derives from SL, SL derives from TP — only ONE may be manual
        if (tpMode === 'manual' && slMode === 'manual') {
            if (r.preferSl) tpMode = 'auto';
            else slMode = 'auto';
        }
        const tpRr = parseRrValue(r.tpRr, 1);
        const slRr = parseRrValue(r.slRr, tpRr);
        const coverFeesInTp = Boolean(r.coverFeesInTp);
        return {
            tpMode, tpRr, slMode, slRr,
            coverFeesInTp,
            coverSpread: r.coverSpread !== false,
            coverSlippage: r.coverSlippage !== false,
            coverCommission: r.coverCommission !== false,
            coverSwap: r.coverSwap !== false,
            coverBeTp: r.coverBeTp !== false,
        };
    }

    function calcFeeOffsetPts(polRaw, feeCtx, openMs, curMs) {
        const pol = normalizeTpPolicy(polRaw);
        if (!pol.coverFeesInTp || !feeCtx) return 0;
        const pipUnit = Math.max(1e-8, Number(feeCtx.pipUnit || 0.01));
        const cs = Math.max(1e-8, Number(feeCtx.contractSize || 1));
        let pts = 0;
        if (pol.coverSpread && Number(feeCtx.spreadPips) > 0) pts += Number(feeCtx.spreadPips) * pipUnit;
        if (pol.coverSlippage && Number(feeCtx.slippagePips) > 0) pts += Number(feeCtx.slippagePips) * pipUnit * 2;
        if (pol.coverCommission && Number(feeCtx.commissionPerLot) > 0) pts += (Number(feeCtx.commissionPerLot) * 2) / cs;
        if (pol.coverSwap && Number(feeCtx.swapPerLotPerDay) !== 0 && curMs > openMs) {
            const tzMs = Number(feeCtx.swapTzOffsetSec || 0) * 1000;
            const nights = Math.max(0, Math.floor((curMs + tzMs) / 86400000) - Math.floor((openMs + tzMs) / 86400000));
            if (nights > 0) pts += (Number(feeCtx.swapPerLotPerDay) * nights) / cs;
        }
        return pts > 0 ? pts : 0;
    }

    function buildFeeCtx(opts, bd, explicitCs) {
        const o = opts && typeof opts === 'object' ? opts : {};
        const b = bd && typeof bd === 'object' ? bd : {};
        const custom = Boolean(o._sizingCustom);
        return {
            contractSize: Math.max(1e-8, Number(explicitCs || b.contractSize || 1)),
            pipUnit: Math.max(1e-8, Number(b.pipUnit || 0.01)),
            spreadPips: Math.max(0, Number(custom ? o.spreadPips : (b.spreadPips ?? o.spreadPips)) || 0),
            slippagePips: Math.max(0, Number(custom ? o.slippagePips : (b.slippagePips ?? o.slippagePips)) || 0),
            commissionPerLot: Math.max(0, Number(custom ? o.commissionPerLot : (b.commissionPerLot ?? o.commissionPerLot)) || 0),
            swapPerLotPerDay: Number(custom ? o.swapPerLotPerDay : (b.swapPerLotPerDay ?? o.swapPerLotPerDay)) || 0,
            swapTzOffsetSec: Number(b.swapTzOffsetSec || o.swapTzOffsetSec || 0),
        };
    }

    function isBeTpCloseTag(tag) {
        const t = String(tag || '').toUpperCase();
        return t.includes('BE_TP') || t === 'BE' || t.includes('BREAKEVEN');
    }

    function formatRr(rr) {
        const n = parseRrValue(rr, 1);
        const s = n >= 1 ? n.toFixed(2).replace(/\.?0+$/, '') : n.toFixed(4).replace(/\.?0+$/, '');
        return `1:${s}`;
    }

    function computeManualTp(dir, entryPrice, slPrice, rr) {
        const entry = Number(entryPrice || 0);
        const sl = Number(slPrice || 0);
        const ratio = parseRrValue(rr, 0);
        if (!(entry > 0) || !(sl > 0) || !(ratio > 0)) return 0;
        const isShort = dir === -1 || String(dir).toUpperCase() === 'SHORT' || String(dir).toUpperCase() === 'SELL';
        // Only apply when SL is on the loss side of entry (ignore trailing profit-locked SL)
        if (isShort ? sl <= entry : sl >= entry) return 0;
        const risk = Math.abs(entry - sl);
        if (!(risk > 1e-12)) return 0;
        return isShort ? (entry - risk * ratio) : (entry + risk * ratio);
    }

    function computeManualSl(dir, entryPrice, tpPrice, rr) {
        const entry = Number(entryPrice || 0);
        const tp = Number(tpPrice || 0);
        const ratio = parseRrValue(rr, 0);
        if (!(entry > 0) || !(tp > 0) || !(ratio > 0)) return 0;
        const isShort = dir === -1 || String(dir).toUpperCase() === 'SHORT' || String(dir).toUpperCase() === 'SELL';
        // Only apply when TP is on the profit side of entry
        if (isShort ? tp >= entry : tp <= entry) return 0;
        const reward = Math.abs(tp - entry);
        if (!(reward > 1e-12)) return 0;
        const risk = reward / ratio;
        return isShort ? (entry + risk) : Math.max(1e-9, entry - risk);
    }

    function isTpCloseTag(tag) {
        const t = String(tag || '').toUpperCase();
        if (!t) return false;
        if (t.includes('BE_TP') || t.includes('BE') || t.includes('SL') || t.includes('STOP')) return false;
        return t.includes('TP') || t.includes('TAKE_PROFIT') || t.includes('TARGET');
    }

    function isSlCloseTag(tag) {
        const t = String(tag || '').toUpperCase();
        if (!t) return false;
        return t.includes('SL') || t.includes('STOP');
    }

    function createBarTpOverride(rawPolicy, feeCtx = null) {
        const pol = normalizeTpPolicy(rawPolicy);
        const isManTp = pol.tpMode === 'manual';
        const isManSl = pol.slMode === 'manual';
        const isFeeTp = Boolean(pol.coverFeesInTp && feeCtx);
        if (!isManTp && !isManSl && !isFeeTp) return null;
        const active = new Map(); // chainId -> { dir, entry, sl, baseTp, tp, openMs, lastOff, entryBar, beMoved, beBar, symbol }
        const closed = new Set(); // chainIds already finalized by manual/fee TP/SL
        const shiftTp = (dir, base, off) => (!(base > 0) ? 0 : (dir > 0 ? base + off : Math.max(1e-9, base - off)));
        const emitTpMod = (id, rec, bar, effTp, tag, out) => {
            out.push({ time: Number(bar.time || 0), action: 'UPDATE_TP', chainId: id, tag, price: Number(bar.close || effTp), sl: rec.sl, tp: effTp, beTrigger: 0, symbol: rec.symbol || String(bar.symbol || '') });
        };

        function closeRec(id, bar, price, tag, out) {
            active.delete(id);
            closed.add(id);
            if (closed.size > 50000) {
                const first = closed.values().next().value;
                if (first !== undefined) closed.delete(first);
            }
            out.push({
                time: Number(bar.time || 0),
                action: 'CLOSE',
                chainId: id,
                tag,
                price,
                open: Number(bar.open || bar.close || 0),
                high: Number(bar.high || bar.close || 0),
                low: Number(bar.low || bar.close || 0),
                close: Number(bar.close || 0),
                qty: 0,
                sl: 0,
                tp: 0,
                beTrigger: 0,
                replaceChain: false,
                symbol: String(bar.symbol || ''),
            });
        }

        function onBar(bar, barSigs, barIdx) {
            const out = [];
            const hi = Number(bar.high ?? bar.close ?? 0);
            const lo = Number(bar.low ?? bar.close ?? 0);
            const sym = barSigs && barSigs[0] && barSigs[0].symbol ? barSigs[0].symbol : '';

            // 1. Check active manual-TP chains against actual OHLC (conservative: SL first, then TP)
            for (const [id, rec] of Array.from(active.entries())) {
                if (barIdx <= rec.entryBar) continue;
                const isShort = rec.dir === -1;
                const hitSl = isShort ? (hi >= rec.sl) : (lo <= rec.sl);
                if (hitSl) {
                    closeRec(id, { ...bar, symbol: rec.symbol || sym }, rec.sl, 'MANUAL_SL', out);
                    continue;
                }
                if (rec.beMoved && barIdx <= rec.beBar) continue;
                if (isFeeTp && pol.coverSwap && rec.baseTp > 0 && (!rec.beMoved || pol.coverBeTp)) {
                    const nextOff = calcFeeOffsetPts(pol, feeCtx, rec.openMs, Number(bar.time || 0));
                    if (Math.abs(nextOff - rec.lastOff) > 1e-8) {
                        rec.lastOff = nextOff;
                        rec.tp = shiftTp(rec.dir, rec.baseTp, nextOff);
                        emitTpMod(id, rec, bar, rec.tp, 'FEE_TP_SWAP', out);
                    }
                }
                const hitTp = rec.tp > 0 && (isShort ? (lo <= rec.tp) : (hi >= rec.tp));
                if (hitTp) {
                    const exitTag = rec.beMoved ? (isManTp || isManSl ? 'MANUAL_BE_TP' : 'TL_BE_TP') : (isManTp || isManSl ? 'MANUAL_TP' : 'FEE_TP');
                    closeRec(id, { ...bar, symbol: rec.symbol || sym }, rec.tp, exitTag, out);
                }
            }

            // 2. Process strategy signals emitted on this bar
            if (Array.isArray(barSigs) && barSigs.length) {
                for (let i = 0; i < barSigs.length; i++) {
                    const sg = barSigs[i];
                    if (!sg || !sg.action) continue;
                    const act = String(sg.action).toUpperCase().trim();
                    const cid = String(sg.chainId || '').trim();
                    if (!cid) { out.push(sg); continue; }

                    if (act === 'BUY' || act === 'SELL') {
                        closed.delete(cid);
                        const dir = act === 'SELL' ? -1 : 1;
                        const openMs = Number(sg.time || bar.time || 0);
                        const off = isFeeTp ? calcFeeOffsetPts(pol, feeCtx, openMs, openMs) : 0;
                        if (isManTp) {
                            const manualBase = computeManualTp(dir, sg.price, sg.sl, pol.tpRr);
                            if (manualBase > 0) {
                                const effTp = shiftTp(dir, manualBase, off);
                                active.set(cid, { dir, entry: Number(sg.price), sl: Number(sg.sl), baseTp: manualBase, tp: effTp, openMs, lastOff: off, entryBar: barIdx, beMoved: false, beBar: -1, symbol: String(sg.symbol || sym || '') });
                                out.push({ ...sg, tp: effTp });
                                continue;
                            }
                        } else if (isManSl) {
                            const manualSl = computeManualSl(dir, sg.price, sg.tp, pol.slRr);
                            if (manualSl > 0) {
                                const baseTp = Number(sg.tp);
                                const effTp = shiftTp(dir, baseTp, off);
                                active.set(cid, { dir, entry: Number(sg.price), sl: manualSl, baseTp, tp: effTp, openMs, lastOff: off, entryBar: barIdx, beMoved: false, beBar: -1, symbol: String(sg.symbol || sym || '') });
                                out.push({ ...sg, sl: manualSl, tp: effTp });
                                continue;
                            }
                        } else if (isFeeTp && Number(sg.tp) > 0) {
                            const baseTp = Number(sg.tp);
                            const effTp = shiftTp(dir, baseTp, off);
                            active.set(cid, { dir, entry: Number(sg.price), sl: Number(sg.sl), baseTp, tp: effTp, openMs, lastOff: off, entryBar: barIdx, beMoved: false, beBar: -1, symbol: String(sg.symbol || sym || '') });
                            out.push({ ...sg, tp: effTp });
                            continue;
                        }
                        out.push(sg);
                        continue;
                    }

                    if (closed.has(cid)) continue;

                    const rec = active.get(cid);
                    if (!rec) { out.push(sg); continue; }

                    if (act === 'UPDATE_SL' || act === 'MODIFY_SL') {
                        if (!isManSl) {
                            if (Number(sg.sl) > 0) rec.sl = Number(sg.sl);
                            out.push({ ...sg, tp: rec.tp });
                        }
                        continue;
                    }

                    if (act === 'UPDATE_TP' || act === 'MODIFY_TP') {
                        const tol = Math.max(1e-6, Math.abs(rec.entry) * 1e-6);
                        if (Number(sg.tp) > 0 && Math.abs(Number(sg.tp) - rec.entry) <= tol) {
                            const offBe = (isFeeTp && pol.coverBeTp) ? calcFeeOffsetPts(pol, feeCtx, rec.openMs, Number(sg.time || bar.time || 0)) : 0;
                            rec.baseTp = rec.entry;
                            rec.lastOff = offBe;
                            rec.tp = shiftTp(rec.dir, rec.entry, offBe);
                            rec.beMoved = true;
                            rec.beBar = barIdx;
                            out.push({ ...sg, sl: rec.sl, tp: rec.tp });
                        } else if (!isManTp && Number(sg.tp) > 0 && isFeeTp) {
                            const off = calcFeeOffsetPts(pol, feeCtx, rec.openMs, Number(sg.time || bar.time || 0));
                            rec.baseTp = Number(sg.tp);
                            rec.lastOff = off;
                            rec.tp = shiftTp(rec.dir, rec.baseTp, off);
                            out.push({ ...sg, sl: rec.sl, tp: rec.tp });
                        }
                        continue;
                    }

                    if (act === 'CLOSE') {
                        if (isTpCloseTag(sg.tag)) continue;
                        if (isFeeTp && pol.coverBeTp && isBeTpCloseTag(sg.tag)) continue;
                        if (isManSl && isSlCloseTag(sg.tag)) continue;
                        active.delete(cid);
                        closed.add(cid);
                        out.push(sg);
                        continue;
                    }

                    out.push(sg);
                }
            }

            return out;
        }

        return { policy: pol, onBar, getActiveCount: () => active.size };
    }

    const api = { MIN_RR, MAX_RR, parseRrValue, normalizeTpPolicy, formatRr, computeManualTp, computeManualSl, calcFeeOffsetPts, buildFeeCtx, isTpCloseTag, isBeTpCloseTag, isSlCloseTag, createBarTpOverride };
    if (root) root.TVChainTpOverride = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
