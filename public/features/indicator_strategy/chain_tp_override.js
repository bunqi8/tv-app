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
        return { tpMode, tpRr, slMode, slRr };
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

    function createBarTpOverride(rawPolicy) {
        const pol = normalizeTpPolicy(rawPolicy);
        const isManTp = pol.tpMode === 'manual';
        const isManSl = pol.slMode === 'manual';
        if (!isManTp && !isManSl) return null;
        const active = new Map(); // chainId -> { dir, entry, sl, tp, entryBar, beMoved, beBar, symbol }
        const closed = new Set(); // chainIds already finalized by manual TP/SL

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
                const hitTp = isShort ? (lo <= rec.tp) : (hi >= rec.tp);
                if (hitTp) {
                    closeRec(id, { ...bar, symbol: rec.symbol || sym }, rec.tp, rec.beMoved ? 'MANUAL_BE_TP' : 'MANUAL_TP', out);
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
                        if (isManTp) {
                            const manualTp = computeManualTp(dir, sg.price, sg.sl, pol.tpRr);
                            if (manualTp > 0) {
                                active.set(cid, {
                                    dir, entry: Number(sg.price), sl: Number(sg.sl), tp: manualTp,
                                    entryBar: barIdx, beMoved: false, beBar: -1, symbol: String(sg.symbol || sym || ''),
                                });
                                out.push({ ...sg, tp: manualTp });
                                continue;
                            }
                        } else if (isManSl) {
                            const manualSl = computeManualSl(dir, sg.price, sg.tp, pol.slRr);
                            if (manualSl > 0) {
                                active.set(cid, {
                                    dir, entry: Number(sg.price), sl: manualSl, tp: Number(sg.tp),
                                    entryBar: barIdx, beMoved: false, beBar: -1, symbol: String(sg.symbol || sym || ''),
                                });
                                out.push({ ...sg, sl: manualSl });
                                continue;
                            }
                        }
                        out.push(sg);
                        continue;
                    }

                    if (closed.has(cid)) continue;

                    const rec = active.get(cid);
                    if (!rec) { out.push(sg); continue; }

                    if (act === 'UPDATE_SL' || act === 'MODIFY_SL') {
                        if (isManTp) {
                            if (Number(sg.sl) > 0) rec.sl = Number(sg.sl);
                            out.push({ ...sg, tp: rec.tp });
                        }
                        // In Manual SL mode, ignore strategy SL updates so 1:R SL stays locked
                        continue;
                    }

                    if (act === 'UPDATE_TP' || act === 'MODIFY_TP') {
                        const tol = Math.max(1e-6, Math.abs(rec.entry) * 1e-6);
                        if (Number(sg.tp) > 0 && Math.abs(Number(sg.tp) - rec.entry) <= tol) {
                            // Preserve dynamic breakeven rescue rule from strategy code
                            rec.tp = rec.entry;
                            rec.beMoved = true;
                            rec.beBar = barIdx;
                            out.push({ ...sg, sl: rec.sl, tp: rec.entry });
                        }
                        // Ignore non-BE strategy TP updates while overridden
                        continue;
                    }

                    if (act === 'CLOSE') {
                        // Suppress premature strategy TP/SL closes — OHLC override governs exit
                        if (isTpCloseTag(sg.tag)) continue;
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

    const api = { MIN_RR, MAX_RR, parseRrValue, normalizeTpPolicy, formatRr, computeManualTp, computeManualSl, isTpCloseTag, isSlCloseTag, createBarTpOverride };
    if (root) root.TVChainTpOverride = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
