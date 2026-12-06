/**
 * MT5 Fleet Mirror Engine — Cross-Account Pending Copy, Multi-Account Linked Sync,
 * Chart Preview Lines, and Instant-Unlink Rejection (Rendered inside Bottom Dock).
 */
(function () {
    'use strict';

    class TVFleetMirror {
        constructor() {
            this.isPopoverOpen = false;
            this.lotMode = (() => {
                try { return localStorage.getItem('tv_fleet_mirror_lot_mode') || 'same'; } catch (_) { return 'same'; }
            })();
            this.qtyOverrides = new Map();
            this.plottedGhosts = new Map(); // `${accId}:${ticket}` -> discovery/sync preview item
            this.ghostChartLines = new Map();
            this._autoPreviewGhostKeys = new Set();
            this._lastObservedTradeSigs = new Map();
            this._selfEditedSigs = new Map();
            this._selfFieldEdits = new Map(); // `${accId}:${ticket}:${field}` -> { ts }
            this._lastDiscovery = null;
            this._ghostEpoch = 0;
            this._init();
        }

        _init() {
            const wireApi = () => {
                const api = window.MT5API;
                if (!api) return false;
                if (this._apiWired) return true;
                this._apiWired = true;
                const onChange = () => this.refreshUI();
                if (typeof api.onAccountUpdate === 'function') api.onAccountUpdate(onChange);
                if (typeof api.onPositionUpdate === 'function') api.onPositionUpdate(onChange);
                if (typeof api.onOrderUpdate === 'function') api.onOrderUpdate(onChange);
                if (typeof api.onDynamicSlUpdate === 'function') api.onDynamicSlUpdate(onChange);
                if (typeof api.onStealthUpdate === 'function') api.onStealthUpdate(onChange);
                if (typeof api.onCopierLinksUpdate === 'function') api.onCopierLinksUpdate(onChange);
                if (typeof api.onFleetMirrorUpdate === 'function') api.onFleetMirrorUpdate(onChange);
                return true;
            };
            if (!wireApi()) {
                const bootInt = setInterval(() => {
                    if (wireApi()) clearInterval(bootInt);
                }, 250);
            }
        }

        _esc(s) {
            return String(s || '').replace(/[&<>"']/g, (ch) => ({
                '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
            }[ch]));
        }

        _getTradeUI() {
            return window.tvTradeUI || window.TradeUIInstance || null;
        }

        _canonSym(sym) {
            if (window.MT5API && typeof window.MT5API.canonicalizeSymbol === 'function') {
                return window.MT5API.canonicalizeSymbol(sym);
            }
            return String(sym || '').split(':').pop().toUpperCase().trim()
                .replace(/(\.(M|I|E|EC|PRO|RAW|STD|R|C|P|A|B|PLUS)|[_+]+)$/i, '');
        }

        _getAccLabel(acc) {
            if (!acc) return 'Account';
            return acc.nickname || acc.broker_name || acc.server || `#${acc.login || acc.id}`;
        }

        _getDedupedOtherAccounts(activeAccId) {
            const api = window.MT5API;
            if (!api || !Array.isArray(api.accounts)) return [];
            const activeAcc = api.getActiveAccount ? api.getActiveAccount() : api.accounts.find(a => String(a.id) === String(activeAccId));
            const activePhys = activeAcc && activeAcc.login
                ? `${String(activeAcc.login).trim()}::${String(activeAcc.server || '').trim().toLowerCase()}`
                : String(activeAccId || '');

            const byPhys = new Map();
            for (const a of api.accounts) {
                if (!a || !a.id) continue;
                if (String(a.id) === String(activeAccId)) continue;
                if (typeof api.isAccountPaused === 'function' && api.isAccountPaused(a.id)) continue;
                const phys = a.login
                    ? `${String(a.login).trim()}::${String(a.server || '').trim().toLowerCase()}`
                    : String(a.id);
                if (phys === activePhys) continue;
                const existing = byPhys.get(phys);
                const isConn = Boolean(a.connected !== false && a.is_connected !== false);
                if (!existing || (!existing.is_connected && isConn)) {
                    byPhys.set(phys, a);
                }
            }
            return Array.from(byPhys.values());
        }

        _extractTradeTargets(accId, trade, isPending) {
            const api = window.MT5API;
            const tkt = trade && trade.ticket;
            const st = (api && typeof api.getStealthTarget === 'function' && tkt != null)
                ? api.getStealthTarget(tkt, accId)
                : null;
            const dyn = (api && typeof api.getDynamicSlRule === 'function' && tkt != null)
                ? api.getDynamicSlRule(tkt, accId)
                : null;
            const effSl = st && Number(st.sl) > 0 ? Number(st.sl) : Number((trade && trade.sl) || 0);
            const effTp = st && Number(st.tp) > 0 ? Number(st.tp) : Number((trade && trade.tp) || 0);
            const hideSl = Boolean((st && st.hide_sl) || (trade && trade.hide_sl));
            const hideTp = Boolean((st && st.hide_tp) || (trade && trade.hide_tp));
            const entry = Number((trade && (isPending ? trade.price : (trade.open_price || trade.price_open || trade.price))) || 0);
            const lots = Number((trade && (trade.lots || trade.volume)) || 0);
            const side = String((trade && trade.type) || 'BUY').toUpperCase().includes('SELL') ? 'SELL' : 'BUY';
            return {
                kind: isPending ? 'pending' : 'position',
                orderType: (trade && (trade.mt5_type || trade.orderType || trade.type)) || side,
                side,
                entry,
                lots,
                sl: effSl > 0 ? effSl : 0,
                tp: effTp > 0 ? effTp : 0,
                hideSl: effSl > 0 ? hideSl : false,
                hideTp: effTp > 0 ? hideTp : false,
                dynRule: dyn && Number(dyn.trigger_price) > 0 ? {
                    trigger_price: Number(dyn.trigger_price || 0),
                    timeframe: String(dyn.timeframe || '1'),
                    fallback_timeframe: String(dyn.fallback_timeframe || dyn.timeframe || '1'),
                    exit_mode: String(dyn.exit_mode || 'market'),
                    exit_preset: String(dyn.exit_preset || 'market'),
                    exit_price: Number(dyn.exit_price || 0),
                    hard_sl: Number(dyn.hard_sl || 0),
                    wick_trail: dyn.wick_trail !== false,
                    hard_sl_locked: Boolean(dyn.hard_sl_locked),
                    hide_sl: Boolean(dyn.hide_sl)
                } : null
            };
        }

        _dynRuleSig(r, dec = 5) {
            if (!r || !(Number(r.trigger_price) > 0)) return 'none';
            const d = Math.max(0, Math.min(8, Number(dec) || 5));
            return [
                Number(r.trigger_price).toFixed(d),
                String(r.timeframe || ''),
                String(r.exit_mode || 'market'),
                String(r.exit_preset || 'market'),
                Number(r.exit_price || 0).toFixed(d),
                Number(r.hard_sl || 0).toFixed(d),
                r.wick_trail !== false ? '1' : '0',
                r.hide_sl ? '1' : '0'
            ].join('|');
        }

        _computeSnapshotDiff(srcTargets, tgtTargets, dec = 2) {
            const eps = Math.max(Math.pow(10, -dec) * 0.6, 1e-8);
            const diffs = [];
            const changedFields = [];
            if (srcTargets.kind === 'pending' && tgtTargets.kind === 'pending' && Math.abs(srcTargets.entry - tgtTargets.entry) > eps) {
                diffs.push(`Entry: ${tgtTargets.entry.toFixed(dec)} → ${srcTargets.entry.toFixed(dec)}`);
                changedFields.push('entry');
            }
            if (Math.abs(srcTargets.sl - tgtTargets.sl) > eps || (srcTargets.sl > 0 && srcTargets.hideSl !== tgtTargets.hideSl)) {
                const fromS = tgtTargets.sl > 0 ? `${tgtTargets.sl.toFixed(dec)}${tgtTargets.hideSl ? '🥷' : ''}` : 'None';
                const toS = srcTargets.sl > 0 ? `${srcTargets.sl.toFixed(dec)}${srcTargets.hideSl ? '🥷' : ''}` : 'None';
                diffs.push(`SL: ${fromS} → ${toS}`);
                changedFields.push('sl');
            }
            if (Math.abs(srcTargets.tp - tgtTargets.tp) > eps || (srcTargets.tp > 0 && srcTargets.hideTp !== tgtTargets.hideTp)) {
                const fromT = tgtTargets.tp > 0 ? `${tgtTargets.tp.toFixed(dec)}${tgtTargets.hideTp ? '🥷' : ''}` : 'None';
                const toT = srcTargets.tp > 0 ? `${srcTargets.tp.toFixed(dec)}${srcTargets.hideTp ? '🥷' : ''}` : 'None';
                diffs.push(`TP: ${fromT} → ${toT}`);
                changedFields.push('tp');
            }
            if (this._dynRuleSig(srcTargets.dynRule, dec) !== this._dynRuleSig(tgtTargets.dynRule, dec)) {
                if (!tgtTargets.dynRule && srcTargets.dynRule) {
                    diffs.push(`Dyn SL: +${srcTargets.dynRule.timeframe}m@${Number(srcTargets.dynRule.trigger_price).toFixed(dec)}`);
                } else if (tgtTargets.dynRule && !srcTargets.dynRule) {
                    diffs.push('Dyn SL: Removed');
                } else {
                    diffs.push(`Dyn SL: → ${srcTargets.dynRule.timeframe}m@${Number(srcTargets.dynRule.trigger_price).toFixed(dec)}`);
                }
                changedFields.push('dyn_sl');
            }
            return { diffs, changedFields };
        }

        _targetsFromSnapshot(snap, sideFallback = 'BUY') {
            if (!snap || typeof snap !== 'object') return null;
            const entry = Number(snap.price || 0);
            const sl = Number(snap.sl || 0);
            const tp = Number(snap.tp || 0);
            const lots = Number(snap.lots || 0);
            if (!(entry > 0 || sl > 0 || tp > 0 || lots > 0)) return null;
            return {
                kind: String(snap.kind || 'position').toLowerCase(),
                orderType: String(snap.order_type || sideFallback),
                side: String(sideFallback || 'BUY').toUpperCase().includes('SELL') ? 'SELL' : 'BUY',
                entry,
                lots,
                sl: sl > 0 ? sl : 0,
                tp: tp > 0 ? tp : 0,
                hideSl: sl > 0 ? Boolean(snap.hide_sl) : false,
                hideTp: tp > 0 ? Boolean(snap.hide_tp) : false,
                dynRule: (snap.dyn_sl_rule && Number(snap.dyn_sl_rule.trigger_price) > 0) ? snap.dyn_sl_rule : null
            };
        }

        markSelfEdited(accountId, ticket, fields = null) {
            const key = `${String(accountId || '')}:${String(ticket || '')}`;
            const cur = this._lastObservedTradeSigs.get(key);
            if (cur) this._selfEditedSigs.set(key, cur);
            this._selfEditedSigs.set(`${key}::pending`, String(Date.now()));
            const list = Array.isArray(fields) && fields.length > 0 ? fields : ['entry', 'sl', 'tp', 'hide_sl', 'hide_tp', 'dyn_sl'];
            const now = Date.now();
            list.forEach((f) => this._selfFieldEdits.set(`${key}:${f}`, now));
        }

        _isRecentlySelfEdited(accountId, ticket, field) {
            const ts = this._selfFieldEdits.get(`${String(accountId || '')}:${String(ticket || '')}:${field}`);
            return Boolean(ts && (Date.now() - ts) < 6000);
        }

        _computeScaledLots(srcLots, targetAcc, sym, key = null) {
            const ui = this._getTradeUI();
            if (key && this.qtyOverrides && this.qtyOverrides.has(key)) {
                const ov = Number(this.qtyOverrides.get(key));
                if (ov > 0) return (ui && ui._snapLotsToSpec) ? ui._snapLotsToSpec(ov, sym) : Number(ov.toFixed(2));
            }
            const baseSrc = Math.max(0.01, Number(srcLots || 0.01));
            let raw = baseSrc;
            if (this.lotMode === 'widget' && ui && Number(ui.lots) > 0) {
                raw = Number(ui.lots);
            } else if (this.lotMode === 'half') {
                raw = Math.max(0.01, baseSrc * 0.5);
            } else if (this.lotMode === 'double') {
                raw = baseSrc * 2.0;
            } else if (this.lotMode === 'scaled') {
                const mult = (targetAcc && Number(targetAcc.lot_multiplier) > 0) ? Number(targetAcc.lot_multiplier) : 1.0;
                raw = Math.max(0.01, baseSrc * mult);
            }
            return (ui && ui._snapLotsToSpec) ? ui._snapLotsToSpec(raw, sym) : Number(raw.toFixed(2));
        }

        getDiscoveryState() {
            const api = window.MT5API;
            const ui = this._getTradeUI();
            if (!api || !ui) {
                return {
                    pendingGroups: [], linkedDiffs: [], linkedGroups: [], linkByTicket: new Map(),
                    allByKey: new Map(), counts: { pending: 0, diff: 0, groups: 0, synced: 0 },
                    symbol: '', canonSym: ''
                };
            }

            const curSym = ui.currentSymbol || '';
            const curCanon = this._canonSym(curSym);
            const activeAcc = api.getActiveAccount ? api.getActiveAccount() : null;
            const activeAccId = activeAcc ? String(activeAcc.id) : String(api.activeAccountId || '');
            const activeAccLabel = activeAcc ? this._getAccLabel(activeAcc) : 'Current Account';
            const dec = ui._getSymbolDecimals ? ui._getSymbolDecimals(curSym) : 2;
            const eps = Math.max(Math.pow(10, -dec) * 0.6, 1e-8);

            const allActivePos = Array.isArray(api.positions) ? api.positions : [];
            const allActiveOrd = (Array.isArray(api.orders) ? api.orders : []).filter(o => !o.isDraft);
            const activeTradeAllMap = new Map();
            for (const p of allActivePos) activeTradeAllMap.set(String(p.ticket), { trade: p, isPending: false });
            for (const o of allActiveOrd) activeTradeAllMap.set(String(o.ticket), { trade: o, isPending: true });

            const allGroups = typeof api.getAllCopierGroups === 'function' ? api.getAllCopierGroups() : [];
            const allLinks = typeof api.getAllCopierLinks === 'function' ? api.getAllCopierLinks() : [];

            const syncedPeerMap = new Map();
            const recordPeerSync = (peerAccId, peerTicket, activeTkt, gid) => {
                const k = `${String(peerAccId)}:${String(peerTicket)}`;
                if (!syncedPeerMap.has(k)) syncedPeerMap.set(k, { targetTicket: activeTkt, groupId: gid });
            };
            for (const grp of allGroups) {
                if (!grp || !Array.isArray(grp.members)) continue;
                const activeM = grp.members.find(m => String(m.account_id) === activeAccId && activeTradeAllMap.has(String(m.ticket)));
                if (!activeM) continue;
                for (const m of grp.members) {
                    if (!m || String(m.account_id) === activeAccId) continue;
                    recordPeerSync(m.account_id, m.ticket, activeM.ticket, grp.group_id);
                }
            }
            for (const lk of allLinks) {
                if (!lk) continue;
                const tA = String(lk.target_account_id || '');
                const tT = String(lk.target_ticket || '');
                const sA = String(lk.source_account_id || '');
                const sT = String(lk.source_ticket || '');
                if (tA === activeAccId && activeTradeAllMap.has(tT) && sA && sA !== activeAccId) {
                    recordPeerSync(sA, sT, tT, lk.group_id);
                } else if (sA === activeAccId && activeTradeAllMap.has(sT) && tA && tA !== activeAccId) {
                    recordPeerSync(tA, tT, sT, lk.group_id);
                }
            }

            // Other connected accounts' PENDING orders matching ONLY current chart ticker (curCanon)
            const otherAccs = this._getDedupedOtherAccounts(activeAccId);
            const allByKey = new Map();
            const pendingGroups = [];
            let pendingTotal = 0;

            for (const acc of otherAccs) {
                const aid = String(acc.id);
                const accLabel = this._getAccLabel(acc);
                const rawOrders = (Array.isArray(acc.orders) ? acc.orders : [])
                    .filter(o => o && this._canonSym(o.symbol) === curCanon);
                if (rawOrders.length === 0) continue;

                const accItems = rawOrders.map(o => {
                    const key = `${aid}:${o.ticket}`;
                    const targets = this._extractTradeTargets(aid, o, true);
                    const syncMeta = syncedPeerMap.get(key) || null;
                    const item = {
                        itemType: 'pending',
                        key,
                        accountId: aid,
                        accountLabel: accLabel,
                        account: acc,
                        ticket: o.ticket,
                        rawTrade: o,
                        symbol: o.symbol,
                        canonSym: curCanon,
                        decimals: dec,
                        scaledLots: this._computeScaledLots(targets.lots, activeAcc, curSym, key),
                        isSyncedToActive: Boolean(syncMeta),
                        syncedToTicket: syncMeta ? syncMeta.targetTicket : null,
                        groupId: syncMeta ? syncMeta.groupId : null,
                        targets
                    };
                    allByKey.set(key, item);
                    return item;
                });
                pendingTotal += accItems.length;
                pendingGroups.push({ accountId: aid, accountLabel: accLabel, items: accItems });
            }

            // Compute linked groups & incoming updates across ALL trades on active account (with badge details for Positions & Orders)
            const linkedDiffs = [];
            const linkedGroups = [];
            const linkByTicket = new Map(); // String(ticket) -> { isLinked, groupId, memberCount, peerLabels, pendingUpdate }

            for (const grp of allGroups) {
                if (!grp || !Array.isArray(grp.members)) continue;
                const curMember = grp.members.find(m => String(m.account_id) === activeAccId && activeTradeAllMap.has(String(m.ticket)));
                if (!curMember) continue;

                const activeEntry = activeTradeAllMap.get(String(curMember.ticket));
                const curTrade = activeEntry.trade;
                const curIsPending = activeEntry.isPending;
                const curKey = `${activeAccId}:${curTrade.ticket}`;
                const curSymT = curTrade.symbol || curSym;
                const tDec = ui._getSymbolDecimals ? ui._getSymbolDecimals(curSymT) : dec;
                const curTargets = this._extractTradeTargets(activeAccId, curTrade, curIsPending);
                const latestSnap = this._targetsFromSnapshot(grp.latest_snapshot || grp.shared_snapshot, curTargets.side);
                const lcMap = (grp.last_changer_by_field && typeof grp.last_changer_by_field === 'object') ? grp.last_changer_by_field : {};
                const exitedPeers = grp.exited_peers && typeof grp.exited_peers === 'object'
                    ? Object.values(grp.exited_peers)
                    : [];

                // Check peer states & collect live peer data for preview/labels
                const groupPeerRows = [];
                const peerLabels = [];
                for (const peerMember of grp.members) {
                    if (!peerMember) continue;
                    const pAccId = String(peerMember.account_id || '');
                    const pTkt = peerMember.ticket;
                    if (pAccId === activeAccId && String(pTkt) === String(curTrade.ticket)) continue;
                    const pAcc = (api.accounts || []).find(a => String(a.id) === pAccId);
                    const pLabel = pAcc ? this._getAccLabel(pAcc) : pAccId;
                    peerLabels.push(`${pLabel} #${pTkt}`);
                    const pPos = pAcc && Array.isArray(pAcc.positions) ? pAcc.positions.find(p => String(p.ticket) === String(pTkt)) : null;
                    const pOrd = pAcc && Array.isArray(pAcc.orders) ? pAcc.orders.find(o => String(o.ticket) === String(pTkt)) : null;
                    const pTrade = pPos || pOrd;
                    const pTargets = pTrade ? this._extractTradeTargets(pAccId, pTrade, Boolean(pOrd && !pPos)) : null;
                    const pKey = `${pAccId}:${pTkt}`;
                    if (pTargets && this._canonSym(pTrade.symbol || curSymT) === curCanon) {
                        allByKey.set(pKey, {
                            itemType: (pOrd && !pPos) ? 'pending' : 'position',
                            key: pKey,
                            accountId: pAccId,
                            accountLabel: pLabel,
                            account: pAcc,
                            ticket: pTrade.ticket,
                            rawTrade: pTrade,
                            symbol: pTrade.symbol,
                            canonSym: curCanon,
                            decimals: tDec,
                            targets: pTargets
                        });
                    }
                    groupPeerRows.push({
                        peerKey: pKey,
                        accountId: pAccId,
                        accountLabel: pLabel,
                        ticket: pTkt,
                        isClosed: Boolean(!pTrade && pAcc && pAcc.connected !== false && pAcc.is_connected !== false),
                        targets: pTargets
                    });
                }

                // Resolve incoming diffs per field: ONLY notify if latestSnap differs AND active member was NOT the last_changer!
                const incomingDiffs = [];
                const proposedTargets = { ...curTargets };
                const changedBySet = new Set();
                let bestSourcePeer = groupPeerRows.find(p => p.targets) || groupPeerRows[0] || null;

                const resolveChangerLabel = (changerKey) => {
                    if (!changerKey) return '';
                    const [cAccId] = String(changerKey).split(':');
                    const cAcc = (api.accounts || []).find(a => String(a.id) === String(cAccId));
                    return cAcc ? this._getAccLabel(cAcc) : cAccId;
                };

                if (latestSnap) {
                    const cmp = this._computeSnapshotDiff(latestSnap, curTargets, tDec);
                    const hasEntryDiff = cmp.changedFields.includes('entry') && curIsPending && latestSnap.kind === 'pending';
                    if (hasEntryDiff && lcMap.entry !== curKey && !this._isRecentlySelfEdited(activeAccId, curTrade.ticket, 'entry')) {
                        proposedTargets.entry = latestSnap.entry;
                        const who = resolveChangerLabel(lcMap.entry);
                        if (who) changedBySet.add(who);
                        incomingDiffs.push(`Entry: ${curTargets.entry.toFixed(tDec)} → ${latestSnap.entry.toFixed(tDec)}`);
                    }
                    const hasTpDiff = cmp.changedFields.includes('tp');
                    const tpOwnerSelf = (lcMap.tp === curKey || lcMap.hide_tp === curKey) ||
                        this._isRecentlySelfEdited(activeAccId, curTrade.ticket, 'tp') ||
                        this._isRecentlySelfEdited(activeAccId, curTrade.ticket, 'hide_tp');
                    if (hasTpDiff && !tpOwnerSelf) {
                        proposedTargets.tp = latestSnap.tp;
                        proposedTargets.hideTp = latestSnap.hideTp;
                        const who = resolveChangerLabel(lcMap.tp || lcMap.hide_tp);
                        if (who) changedBySet.add(who);
                        const fT = curTargets.tp > 0 ? `${curTargets.tp.toFixed(tDec)}${curTargets.hideTp ? '🥷' : ''}` : 'None';
                        const tT = latestSnap.tp > 0 ? `${latestSnap.tp.toFixed(tDec)}${latestSnap.hideTp ? '🥷' : ''}` : 'None';
                        incomingDiffs.push(`TP: ${fT} → ${tT}`);
                    }
                    const hasSlDiff = cmp.changedFields.includes('sl');
                    const slOwnerSelf = (lcMap.sl === curKey || lcMap.hide_sl === curKey) ||
                        this._isRecentlySelfEdited(activeAccId, curTrade.ticket, 'sl') ||
                        this._isRecentlySelfEdited(activeAccId, curTrade.ticket, 'hide_sl');
                    if (hasSlDiff && !slOwnerSelf) {
                        proposedTargets.sl = latestSnap.sl;
                        proposedTargets.hideSl = latestSnap.hideSl;
                        const who = resolveChangerLabel(lcMap.sl || lcMap.hide_sl);
                        if (who) changedBySet.add(who);
                        const fS = curTargets.sl > 0 ? `${curTargets.sl.toFixed(tDec)}${curTargets.hideSl ? '🥷' : ''}` : 'None';
                        const tS = latestSnap.sl > 0 ? `${latestSnap.sl.toFixed(tDec)}${latestSnap.hideSl ? '🥷' : ''}` : 'None';
                        incomingDiffs.push(`SL: ${fS} → ${tS}`);
                    }
                    const hasDynDiff = cmp.changedFields.includes('dyn_sl');
                    const dynOwnerSelf = (lcMap.dyn_sl === curKey) || this._isRecentlySelfEdited(activeAccId, curTrade.ticket, 'dyn_sl');
                    if (hasDynDiff && !dynOwnerSelf) {
                        proposedTargets.dynRule = latestSnap.dynRule ? { ...latestSnap.dynRule } : null;
                        const who = resolveChangerLabel(lcMap.dyn_sl);
                        if (who) changedBySet.add(who);
                        if (!curTargets.dynRule && latestSnap.dynRule) {
                            incomingDiffs.push(`Dyn SL: +${latestSnap.dynRule.timeframe}m@${Number(latestSnap.dynRule.trigger_price).toFixed(tDec)}`);
                        } else if (curTargets.dynRule && !latestSnap.dynRule) {
                            incomingDiffs.push('Dyn SL: Removed');
                        } else if (latestSnap.dynRule) {
                            incomingDiffs.push(`Dyn SL: → ${latestSnap.dynRule.timeframe}m@${Number(latestSnap.dynRule.trigger_price).toFixed(tDec)}`);
                        }
                    }
                }

                // Exit / Close / Cancel prompt from peer
                const activeExitPeer = exitedPeers.find(ep => String(ep.account_id || '') !== activeAccId) ||
                    groupPeerRows.find(p => p.isClosed);

                let pendingUpdate = null;
                if (activeExitPeer && incomingDiffs.length === 0) {
                    const pLbl = activeExitPeer.account_label || activeExitPeer.accountLabel || 'Peer';
                    const reasonTxt = activeExitPeer.reason === 'cancelled' || curIsPending ? 'cancelled' : 'closed';
                    pendingUpdate = {
                        groupId: grp.group_id,
                        sig: `${grp.group_id}:exit:${curTrade.ticket}:${activeExitPeer.ticket}`,
                        isExitPrompt: true,
                        isClosed: true,
                        exitReason: reasonTxt,
                        sourceAccountId: activeExitPeer.account_id || activeExitPeer.accountId,
                        sourceAccountLabel: pLbl,
                        sourceTicket: activeExitPeer.ticket,
                        targetAccountId: activeAccId,
                        targetTicket: curTrade.ticket,
                        targetIsPending: curIsPending,
                        targetTrade: curTrade,
                        targetTargets: curTargets,
                        decimals: tDec,
                        diffs: [`${pLbl} #${activeExitPeer.ticket} ${reasonTxt}`]
                    };
                } else if (incomingDiffs.length > 0) {
                    const changedByLabel = Array.from(changedBySet).join(', ') || (bestSourcePeer ? bestSourcePeer.accountLabel : 'Linked Peer');
                    pendingUpdate = {
                        groupId: grp.group_id,
                        sig: `${grp.group_id}:mod:${curTrade.ticket}:${incomingDiffs.join('|')}`,
                        isExitPrompt: false,
                        isClosed: false,
                        sourceAccountId: bestSourcePeer ? bestSourcePeer.accountId : '',
                        sourceAccountLabel: changedByLabel,
                        sourceTicket: bestSourcePeer ? bestSourcePeer.ticket : 0,
                        sourceTargets: proposedTargets,
                        proposedTargets,
                        targetAccountId: activeAccId,
                        targetTicket: curTrade.ticket,
                        targetIsPending: curIsPending,
                        targetTrade: curTrade,
                        targetTargets: curTargets,
                        decimals: tDec,
                        diffs: incomingDiffs,
                        link: {
                            target_account_id: activeAccId,
                            target_ticket: curTrade.ticket,
                            source_account_id: bestSourcePeer ? bestSourcePeer.accountId : '',
                            source_ticket: bestSourcePeer ? bestSourcePeer.ticket : 0,
                            source_symbol: curSymT,
                            link_type: curMember.link_type || 'copied'
                        }
                    };
                }

                if (pendingUpdate) linkedDiffs.push(pendingUpdate);

                linkByTicket.set(String(curTrade.ticket), {
                    isLinked: true,
                    groupId: grp.group_id,
                    memberCount: grp.members.length,
                    peerLabels,
                    pendingUpdate
                });

                linkedGroups.push({
                    groupId: grp.group_id,
                    memberCount: grp.members.length,
                    curTicket: curTrade.ticket,
                    curSymbol: curSymT,
                    curAccountId: activeAccId,
                    curIsPending,
                    curTrade,
                    curTargets,
                    peers: groupPeerRows,
                    exitedPeers,
                    pendingUpdate
                });
            }

            const state = {
                symbol: curSym,
                canonSym: curCanon,
                activeAccId,
                activeAccLabel,
                decimals: dec,
                eps,
                pendingGroups,
                linkedDiffs,
                linkedGroups,
                linkByTicket,
                allByKey,
                counts: {
                    pending: pendingTotal,
                    diff: linkedDiffs.length,
                    groups: linkedGroups.length
                }
            };
            this._lastDiscovery = state;
            return state;
        }

        // Retired top-left pill / detached popover / banner — keep method for safe legacy callers
        renderPill() {
            const oldIds = ['tv-fleet-mirror-pill', 'tv-fleet-mirror-popover', 'tv-fleet-diff-bar'];
            for (const id of oldIds) {
                try {
                    const el = document.getElementById(id);
                    if (el) el.remove();
                } catch (_) {}
            }
            const iframes = document.querySelectorAll('iframe');
            for (const f of iframes) {
                try {
                    const doc = f.contentDocument;
                    const p = doc && doc.getElementById('tv-fleet-mirror-pill');
                    if (p) p.remove();
                } catch (_) {}
            }
        }

        refreshUI() {
            const ui = this._getTradeUI();
            if (!ui) return;
            const st = this.getDiscoveryState();
            if (typeof ui.syncNativeChartLines === 'function') {
                this.syncGhostLines(ui);
            }
            if (window.TVBrokerPanel && typeof window.TVBrokerPanel.scheduleRefresh === 'function') {
                window.TVBrokerPanel.scheduleRefresh('mt5');
            }
            if (window.TVBottomDock && typeof window.TVBottomDock.syncTradingControls === 'function') {
                window.TVBottomDock.syncTradingControls();
            }
            return st;
        }

        _syncPreviewPriceScale(ui, focusKey = null, forceReset = false) {
            if (!window.TVHoverPriceScale || typeof window.TVHoverPriceScale.sync !== 'function') return;
            const tradeUI = ui || this._getTradeUI();
            if (!tradeUI) return;
            if (forceReset && tradeUI._hoverScaleState && tradeUI._hoverScaleState.userModifiedScale && typeof window.TVHoverPriceScale.cancel === 'function') {
                window.TVHoverPriceScale.cancel(tradeUI);
            }
            if (focusKey && this.plottedGhosts.has(focusKey)) {
                window.TVHoverPriceScale.sync(tradeUI, `__FLEET__:${focusKey}`, null);
            } else if (this.plottedGhosts.size > 0) {
                window.TVHoverPriceScale.sync(tradeUI, '__FLEET_ALL__', null);
            } else if (!tradeUI._hoveredOrderTicket) {
                window.TVHoverPriceScale.sync(tradeUI, null, null);
            }
        }

        toggleGhostPlot(key) {
            if (!key) return;
            let added = false;
            if (this.plottedGhosts.has(key)) {
                this.plottedGhosts.delete(key);
            } else {
                const st = this._lastDiscovery || this.getDiscoveryState();
                const item = st.allByKey.get(key);
                if (item) {
                    this.plottedGhosts.set(key, item);
                    added = true;
                }
            }
            this.refreshUI();
            this._syncPreviewPriceScale(null, added ? key : null, added);
        }

        _removeGhostGroup(group) {
            if (!group) return;
            group.destroyed = true;
            ['entryLine', 'tpLine', 'slLine', 'dynLine'].forEach(k => {
                if (group[k]) {
                    try { group[k].remove(); } catch (_) {}
                    group[k] = null;
                }
            });
        }

        syncGhostLines(tradeUI) {
            const ui = tradeUI || this._getTradeUI();
            const tvW = (ui && ui.chartWidget) || window.tvWidget;
            if (!ui || !tvW) return;
            let chart = null;
            try { chart = typeof tvW.activeChart === 'function' ? tvW.activeChart() : (typeof tvW.chart === 'function' ? tvW.chart() : null); } catch (_) { chart = null; }
            if (!chart || typeof chart.createOrderLine !== 'function') return;

            const st = this._lastDiscovery || this.getDiscoveryState();
            const activeKeys = new Set();
            for (const key of Array.from(this.plottedGhosts.keys())) {
                const liveItem = st.allByKey.get(key) || (this.plottedGhosts.get(key) && this.plottedGhosts.get(key)._isSyncDiffGhost ? this.plottedGhosts.get(key) : null);
                if (!liveItem) {
                    this.plottedGhosts.delete(key);
                    continue;
                }
                this.plottedGhosts.set(key, liveItem);
                activeKeys.add(key);
            }

            for (const [key, grp] of this.ghostChartLines.entries()) {
                if (!activeKeys.has(key)) {
                    this._removeGhostGroup(grp);
                    this.ghostChartLines.delete(key);
                }
            }

            const epoch = this._ghostEpoch;
            const ensureLine = (grp, prop, createFlag, price, color, style, text, lots, isLeftPend, role) => {
                if (!(price > 0)) {
                    if (grp[prop]) {
                        try { grp[prop].remove(); } catch (_) {}
                        grp[prop] = null;
                        grp[`last_${prop}`] = null;
                    }
                    return;
                }
                const applyProps = (ln) => {
                    try {
                        if (grp[`last_${prop}_px`] !== price) { grp[`last_${prop}_px`] = price; ln.setPrice(price); }
                        if (grp[`last_${prop}_txt`] !== text) { grp[`last_${prop}_txt`] = text; ln.setText(text); }
                        if (grp[`last_${prop}_qty`] !== lots) { grp[`last_${prop}_qty`] = lots; ln.setQuantity(lots); }
                        if (!grp[`styled_${prop}`]) {
                            grp[`styled_${prop}`] = true;
                            ln.setLineStyle(style)
                                .setLineWidth(1)
                                .setExtendLeft(true)
                                .setEditable(false)
                                .setCancellable(false);
                            if (typeof ln.setLineLength === 'function') ln.setLineLength(isLeftPend ? -16 : 16, 'pixel');
                            if (typeof ln.setBodyFont === 'function') ln.setBodyFont('bold 9px Verdana');
                            if (typeof ln.setQuantityFont === 'function') ln.setQuantityFont('bold 9px Verdana');
                            if (typeof ui._styleOrderTargetLine === 'function') {
                                ui._styleOrderTargetLine(ln, color, 0.78);
                            }
                        }
                        if (typeof ui._patchLineOrderIdCanvasRenderer === 'function' && !ln._tvOrderRendererPatched) {
                            ui._patchLineOrderIdCanvasRenderer(ln, `__FLEET__:${grp.key}`, 0.78, role || 'sl');
                        }
                    } catch (_) {}
                };

                if (grp[prop]) {
                    applyProps(grp[prop]);
                } else if (!grp[createFlag]) {
                    grp[createFlag] = true;
                    Promise.resolve(chart.createOrderLine()).then((ln) => {
                        grp[createFlag] = false;
                        if (grp.destroyed || epoch !== this._ghostEpoch || !this.plottedGhosts.has(grp.key)) {
                            try { if (ln) ln.remove(); } catch (_) {}
                            return;
                        }
                        grp[prop] = ln;
                        applyProps(ln);
                    }).catch(() => { grp[createFlag] = false; });
                }
            };

            for (const [key, item] of this.plottedGhosts.entries()) {
                let grp = this.ghostChartLines.get(key);
                if (!grp) {
                    grp = { key, destroyed: false };
                    this.ghostChartLines.set(key, grp);
                }
                const t = item.targets;
                const tag = `👁 ${item.accountLabel || 'Peer'}`;
                const isPend = item.itemType === 'pending';
                const lotsStr = `${t.side === 'BUY' ? '+' : '-'}${t.lots}`;
                const entryColor = '#8b5cf6';
                const dynTf = (t.dynRule && t.dynRule.timeframe && typeof ui._formatDynTfLabel === 'function') ? ` ${ui._formatDynTfLabel(t.dynRule.timeframe)}` : '';
                ensureLine(grp, 'entryLine', '_cEntry', isPend ? t.entry : 0, entryColor, 2, `${tag} · ${String(t.orderType || t.side).replace(/^(BUY|SELL)[_\s]+/i, '').replace(/_/g, ' ')}`, lotsStr, isPend, 'main');
                ensureLine(grp, 'tpLine', '_cTp', t.tp, '#089981', 1, `${tag} TP${t.hideTp ? ' 🥷' : ''}`, lotsStr, isPend, 'tp');
                ensureLine(grp, 'slLine', '_cSl', t.sl, '#f97316', 1, `${tag} SL${t.hideSl ? ' 🥷' : ''}`, lotsStr, isPend, 'sl');
                ensureLine(grp, 'dynLine', '_cDyn', t.dynRule ? Number(t.dynRule.trigger_price) : 0, '#8b5cf6', 1, `${tag} ⚡${dynTf}`, lotsStr, isPend, 'sl');
            }
        }

        clearAutoPreviewGhost(key) {
            if (!key || !this._autoPreviewGhostKeys || !this._autoPreviewGhostKeys.has(key)) return;
            this._autoPreviewGhostKeys.delete(key);
            this.plottedGhosts.delete(key);
            const ui = this._getTradeUI();
            if (ui) {
                this.syncGhostLines(ui);
                this._syncPreviewPriceScale(ui, null);
            }
        }

        clearAllGhosts() {
            this._ghostEpoch++;
            this.plottedGhosts.clear();
            if (this._autoPreviewGhostKeys) this._autoPreviewGhostKeys.clear();
            for (const grp of this.ghostChartLines.values()) {
                this._removeGhostGroup(grp);
            }
            this.ghostChartLines.clear();
            this._syncPreviewPriceScale(null, null);
        }

        async clonePendingToDraft(item, customLots = null) {
            const ui = this._getTradeUI();
            const api = window.MT5API;
            if (!ui || !api || !item || !item.targets || item.itemType !== 'pending') return;
            const activeAcc = api.getActiveAccount ? api.getActiveAccount() : null;
            const targetAccId = activeAcc ? String(activeAcc.id) : String(api.activeAccountId || '');
            const targetSym = api.resolveBrokerSymbolForAccount(item.symbol || ui.currentSymbol, targetAccId);
            const t = item.targets;
            const rawChosen = (customLots && customLots > 0) ? customLots : this._computeScaledLots(t.lots, activeAcc, targetSym || ui.currentSymbol, item.key);
            const chosenLots = (ui && ui._snapLotsToSpec) ? ui._snapLotsToSpec(rawChosen, targetSym || ui.currentSymbol) : Number(rawChosen);

            const srcLots = Number(t.lots || 0);
            const qtyCustom = Math.abs(Number(chosenLots) - srcLots) > 1e-6;
            const stagedQtyNote = `From ${item.accountLabel} #${item.ticket} (${chosenLots} lots)`;

            ui.openDraftOrderLine(t.side, t.entry, {
                lots: chosenLots,
                sl: t.sl || 0,
                tp: t.tp || 0,
                hide_sl: Boolean(t.hideSl),
                hide_tp: Boolean(t.hideTp),
                dynSlRule: t.dynRule ? { ...t.dynRule, state: 'pending_order' } : null,
                copiedFrom: {
                    source_account_id: String(item.accountId),
                    source_ticket: Number(item.ticket),
                    source_symbol: String(item.symbol || ''),
                    source_lots: srcLots,
                    target_lots: Number(chosenLots),
                    qty_custom: qtyCustom,
                    link_type: 'copied'
                },
                editorOpts: { force: true, stagedQtyNote }
            });
            if (window.TVHoverPriceScale && typeof window.TVHoverPriceScale.sync === 'function') {
                setTimeout(() => window.TVHoverPriceScale.sync(ui, '__DRAFT__', null), 60);
            }
        }

        async recordClonedLink({ targetAccountId, targetTicket, sourceAccountId, sourceTicket, symbol, sourceSymbol, side, kind, orderType, price, lots, sourceLots, targetLots, qtyCustom, sl, tp, hideSl, hideTp, dynSlRule, linkType = 'copied', isSyncAccept = false }) {
            const api = window.MT5API;
            if (!api || !targetAccountId || !targetTicket) return;
            const snap = {
                kind: kind || 'pending',
                order_type: orderType || '',
                price: Number(price || 0),
                lots: Number(targetLots !== undefined ? targetLots : (lots || 0)),
                sl: Number(sl || 0),
                tp: Number(tp || 0),
                hide_sl: Boolean(hideSl),
                hide_tp: Boolean(hideTp),
                dyn_sl_rule: dynSlRule || null
            };
            if (isSyncAccept && typeof api.ackCopierSync === 'function') {
                return await api.ackCopierSync(targetAccountId, targetTicket, snap);
            }
            if (!sourceAccountId || !sourceTicket) return;
            const tLots = snap.lots;
            const sLots = Number(sourceLots !== undefined ? sourceLots : (lots || 0));
            return await api.upsertCopierLink({
                target_account_id: String(targetAccountId),
                target_ticket: Number(targetTicket),
                source_account_id: String(sourceAccountId),
                source_ticket: Number(sourceTicket),
                symbol_canonical: this._canonSym(symbol || sourceSymbol),
                source_symbol: String(sourceSymbol || ''),
                target_symbol: String(symbol || ''),
                side: String(side || '').toUpperCase(),
                link_type: linkType || 'copied',
                source_lots: sLots,
                target_lots: tLots,
                qty_custom: Boolean(qtyCustom !== undefined ? qtyCustom : (sLots > 0 && tLots > 0 && Math.abs(sLots - tLots) > 1e-6)),
                is_sync_accept: Boolean(isSyncAccept),
                last_synced_snapshot: snap
            });
        }

        reviewUpdateOnChart(diffItem) {
            if (!diffItem) return;
            if (diffItem.isExitPrompt) {
                this.mirrorCloseLinked(diffItem);
                return;
            }
            const ui = this._getTradeUI();
            if (!ui) return;
            const sym = (diffItem.targetTrade && diffItem.targetTrade.symbol) || ui.currentSymbol;
            if (ui._normalizeCleanSymbol && this._canonSym(sym) !== this._canonSym(ui.currentSymbol)) {
                if (window.FyersAPI && window.FyersAPI.showToast) {
                    window.FyersAPI.showToast(`Switch chart to ${this._canonSym(sym)} to preview update on chart`, 'info');
                }
                return;
            }
            const ghostKey = `sync:${diffItem.targetAccountId}:${diffItem.targetTicket}`;
            const wasPlotted = this.plottedGhosts.has(ghostKey);
            this.plottedGhosts.set(ghostKey, {
                _isSyncDiffGhost: true,
                key: ghostKey,
                itemType: diffItem.targetIsPending ? 'pending' : 'position',
                accountLabel: `${diffItem.sourceAccountLabel || 'Peer'} Update`,
                targets: diffItem.proposedTargets
            });
            if (!wasPlotted && this._autoPreviewGhostKeys) this._autoPreviewGhostKeys.add(ghostKey);

            this._stageTargetsOnChart(
                diffItem.targetAccountId,
                diffItem.targetTicket,
                sym,
                diffItem.targetIsPending,
                diffItem.proposedTargets,
                'copied',
                {
                    sourceAccountId: diffItem.sourceAccountId,
                    sourceTicket: diffItem.sourceTicket,
                    sourceSymbol: sym,
                    isSyncUpdate: true,
                    syncGroupId: diffItem.groupId,
                    qtyNote: `Update from ${diffItem.sourceAccountLabel}: ${diffItem.diffs.join(' · ')}`,
                    _ghostKeyOverride: ghostKey
                }
            );
            if (window.TVHoverPriceScale && typeof window.TVHoverPriceScale.sync === 'function') {
                setTimeout(() => window.TVHoverPriceScale.sync(ui, diffItem.targetTicket, null), 60);
            }
        }

        _stageTargetsOnChart(targetAccId, ticket, symbol, isPending, srcTargets, linkType, sourceInfo) {
            const ui = this._getTradeUI();
            if (!ui) return;
            const ghostKey = sourceInfo._ghostKeyOverride || `${sourceInfo.sourceAccountId}:${sourceInfo.sourceTicket}`;
            const st = this._lastDiscovery || this.getDiscoveryState();
            if (!sourceInfo._ghostKeyOverride) {
                const gItem = st.allByKey.get(ghostKey);
                const wasAlreadyPlotted = this.plottedGhosts.has(ghostKey);
                if (gItem) {
                    this.plottedGhosts.set(ghostKey, gItem);
                    if (!wasAlreadyPlotted && this._autoPreviewGhostKeys) {
                        this._autoPreviewGhostKeys.add(ghostKey);
                    }
                }
            }

            if (isPending) {
                const ordData = ui.nativeOrderLines ? ui.nativeOrderLines.get(ticket) : null;
                const ordObj = (ordData && ordData.ord) || ((window.MT5API && window.MT5API.orders) || []).find(o => String(o.ticket) === String(ticket));
                if (!ordObj) return;
                ui.openPendingOrderInlineEditor(ordObj, ordData, ordData && ordData.line, {
                    nextPrice: srcTargets.entry,
                    nextTp: srcTargets.tp || 0,
                    nextSl: srcTargets.sl || 0,
                    hideTp: Boolean(srcTargets.hideTp),
                    hideSl: Boolean(srcTargets.hideSl),
                    stagedDynRule: srcTargets.dynRule ? { ...srcTargets.dynRule } : null,
                    stagedQtyNote: sourceInfo.qtyNote || '',
                    _autoPreviewGhostKey: ghostKey,
                    stagedLinkMeta: { ...sourceInfo, linkType }
                });
            } else {
                const posData = ui.nativeLines ? ui.nativeLines.get(ticket) : null;
                const posObj = (posData && posData.pos) || ((window.MT5API && window.MT5API.positions) || []).find(p => String(p.ticket) === String(ticket));
                if (!posObj) return;
                ui._openInlineProtectionEditor(posData, posObj, posData && posData.posLine, {
                    nextTp: srcTargets.tp || 0,
                    nextSl: srcTargets.sl || 0,
                    hideTp: Boolean(srcTargets.hideTp),
                    hideSl: Boolean(srcTargets.hideSl),
                    stagedDynRule: srcTargets.dynRule ? { ...srcTargets.dynRule } : null,
                    stagedQtyNote: sourceInfo.qtyNote || '',
                    _autoPreviewGhostKey: ghostKey,
                    stagedLinkMeta: { ...sourceInfo, linkType }
                });
            }
            this.syncGhostLines(ui);
        }

        async confirmUpdateDirect(diffItem) {
            const api = window.MT5API;
            const ui = this._getTradeUI();
            if (!api || !diffItem) return { success: false };
            if (diffItem.isExitPrompt) {
                if (diffItem.targetIsPending) {
                    const res = await api.cancelPendingOrder({ accountId: diffItem.targetAccountId, ticket: diffItem.targetTicket });
                    if (!res || res.success === false) return res;
                } else {
                    const res = await api.closePosition({ accountId: diffItem.targetAccountId, ticket: diffItem.targetTicket });
                    if (!res || res.success === false) return res;
                }
                await api.ackCopierSync(diffItem.targetAccountId, diffItem.targetTicket, null);
                await api.fetchFleetMirrorSnapshot().catch(() => {});
                if (ui && typeof ui.syncNativeChartLines === 'function') ui.syncNativeChartLines();
                this.refreshUI();
                return { success: true };
            }

            const t = diffItem.proposedTargets;
            const accId = diffItem.targetAccountId;
            let finalTicket = diffItem.targetTicket;
            const dec = diffItem.decimals || 2;

            if (diffItem.targetIsPending) {
                const res = await api.modifyPendingOrder({
                    ticket: finalTicket,
                    accountId: accId,
                    price: t.entry,
                    lots: Number(diffItem.targetTrade.lots),
                    tp: t.tp || 0,
                    sl: t.sl || 0,
                    hideTp: Boolean(t.hideTp),
                    hideSl: Boolean(t.hideSl)
                });
                if (!res || res.success === false) return res;
                finalTicket = res.new_ticket || res.ticket || finalTicket;
            } else {
                const res = await api.modifyPosition({
                    ticket: finalTicket,
                    accountId: accId,
                    tp: t.tp || 0,
                    sl: t.sl || 0,
                    hideTp: Boolean(t.hideTp),
                    hideSl: Boolean(t.hideSl)
                });
                if (!res || res.success === false) return res;
            }

            if (t.dynRule && t.dynRule.trigger_price > 0 && typeof api.setDynamicSlRule === 'function') {
                await api.setDynamicSlRule({
                    accountId: accId,
                    ticket: finalTicket,
                    symbol: diffItem.targetTrade.symbol,
                    triggerPrice: t.dynRule.trigger_price,
                    timeframe: t.dynRule.timeframe,
                    fallbackTimeframe: t.dynRule.fallback_timeframe || t.dynRule.timeframe,
                    exitMode: t.dynRule.exit_mode || 'market',
                    exitPreset: t.dynRule.exit_preset || 'market',
                    exitPrice: t.dynRule.exit_price || 0,
                    hardSl: t.sl > 0 ? t.sl : (t.dynRule.hard_sl || 0),
                    digits: dec,
                    wickTrail: t.dynRule.wick_trail !== false,
                    hardSlLocked: Boolean(t.dynRule.hard_sl_locked),
                    hideSl: Boolean(t.dynRule.hide_sl),
                    hideTp: Boolean(t.hideTp || t.dynRule.hide_sl)
                }).catch(() => {});
            } else if (!t.dynRule && diffItem.targetTargets?.dynRule && typeof api.deleteDynamicSlRule === 'function') {
                await api.deleteDynamicSlRule(finalTicket, accId, diffItem.targetTrade.symbol).catch(() => {});
            }

            await api.ackCopierSync(accId, finalTicket, {
                kind: diffItem.targetIsPending ? 'pending' : 'position',
                order_type: diffItem.targetTrade.mt5_type || diffItem.targetTrade.orderType || diffItem.targetTrade.type || '',
                price: diffItem.targetIsPending ? t.entry : Number(diffItem.targetTrade.open_price || 0),
                lots: Number(diffItem.targetTrade.lots || 0),
                sl: t.sl || 0,
                tp: t.tp || 0,
                hide_sl: Boolean(t.hideSl),
                hide_tp: Boolean(t.hideTp),
                dyn_sl_rule: t.dynRule || null
            });
            await api.fetchFleetMirrorSnapshot().catch(() => {});
            if (ui && typeof ui.syncNativeChartLines === 'function') ui.syncNativeChartLines();
            this.refreshUI();
            return { success: true };
        }

        async rejectAndUnlink(diffOrAccId, maybeTicket = null) {
            const api = window.MT5API;
            const ui = this._getTradeUI();
            const accId = (diffOrAccId && typeof diffOrAccId === 'object') ? diffOrAccId.targetAccountId : diffOrAccId;
            const ticket = (diffOrAccId && typeof diffOrAccId === 'object') ? diffOrAccId.targetTicket : maybeTicket;
            if (!api || !accId || !ticket) return { success: false };

            if (ui && ui._pendingTargetConfirm && String(ui._pendingTargetConfirm.ticket) === String(ticket)) {
                ui._dismissTargetConfirmBar({ revert: true });
            }
            this.clearAutoPreviewGhost(`sync:${accId}:${ticket}`);
            const res = await api.deleteCopierLink(accId, ticket);
            await api.fetchFleetMirrorSnapshot().catch(() => {});
            this.refreshUI();
            return res;
        }

        mirrorCloseLinked(diffItem) {
            const ui = this._getTradeUI();
            if (!ui || !diffItem) return;
            const meta = {
                sourceAccountId: diffItem.sourceAccountId,
                sourceTicket: diffItem.sourceTicket,
                isExitPrompt: true,
                qtyNote: `${diffItem.sourceAccountLabel} #${diffItem.sourceTicket} ${diffItem.exitReason || 'closed'}`
            };
            if (diffItem.targetIsPending) {
                const ordData = ui.nativeOrderLines ? ui.nativeOrderLines.get(diffItem.targetTicket) : null;
                const ordObj = (ordData && ordData.ord) || diffItem.targetTrade;
                ui._queueCancelOrderConfirm(ordData, ordObj, ordData && ordData.line);
            } else {
                const posData = ui.nativeLines ? ui.nativeLines.get(diffItem.targetTicket) : null;
                const posObj = (posData && posData.pos) || diffItem.targetTrade;
                ui._queueClosePositionConfirm(posData, posObj, posData && posData.posLine);
            }
            if (ui._pendingTargetConfirm && String(ui._pendingTargetConfirm.ticket) === String(diffItem.targetTicket)) {
                ui._pendingTargetConfirm.stagedLinkMeta = meta;
                ui._pendingTargetConfirm.stagedQtyNote = meta.qtyNote;
                ui._renderTargetConfirmBar();
            }
        }
    }

    window.TVFleetMirror = new TVFleetMirror();
})();
