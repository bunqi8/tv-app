/**
 * FYERS Rich Symbol Spec UI & Market Status Integration
 * ---------------------------------------------------------------------------
 * Consumes FyersSymbolSpec (multiSymbols + IDB cache) cleanly across:
 *   - Market status & TradingView symbolInfo (session, minmov, pricescale, description)
 *   - Trade UI volume/lot step, tick size, spot-index guard, circuit/freeze info
 *   - Watchlist availability, descriptions, market hours, and rich tooltips
 *   - Broker Panel row tooltips & compact spec subtitles (Lot, Tick, Freeze, Circuit)
 */
(function (global) {
    'use strict';

    const _queuedBatchSyms = new Set();
    let _batchTimer = null;

    function escHtml(v) {
        return String(v ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function fmtCompactNum(n) {
        const num = Number(n);
        if (!Number.isFinite(num) || num <= 0) return '';
        if (num >= 1e7) return `${(num / 1e7).toFixed(2).replace(/\.?0+$/, '')}Cr`;
        if (num >= 1e5) return `${(num / 1e5).toFixed(2).replace(/\.?0+$/, '')}L`;
        if (num >= 1e3) return `${(num / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
        return String(num);
    }

    function fmtNumPlain(n) {
        const num = Number(n);
        if (!Number.isFinite(num)) return '';
        return num.toLocaleString('en-IN', { maximumFractionDigits: 4 });
    }

    function isIndianTickerName(symbol) {
        const u = String(symbol || '').toUpperCase().trim();
        if (!u) return false;
        if (/^(NSE|BSE|MCX|NFO|BFO):/.test(u)) return true;
        if (global.FyersSymbolSpec && typeof global.FyersSymbolSpec.getCachedOnly === 'function') {
            if (global.FyersSymbolSpec.getCachedOnly(u)) return true;
        }
        const bare = u.includes(':') ? u.split(':').pop().trim() : u;
        if (/-(INDEX|EQ|BE|SM|BZ)$/.test(bare)) return true;
        if (/(NIFTY|SENSEX|BANKEX|MIDCP|FINNIFTY|CRUDEOIL|GOLDM|SILVERM|NATURALGAS)/.test(bare)) return true;
        if (/^[A-Z]+\d{2}(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC|[1-9OND]\d{2})(FUT|\d+(CE|PE))$/.test(bare)) return true;
        return false;
    }

    function parsePrimarySessionRange(sessionStr, fallbackRange = '0915-1530') {
        const raw = String(sessionStr || '').trim();
        let chosen = '';
        if (raw) {
            const slashParts = raw.split('/').map((s) => s.trim()).filter(Boolean);
            const candidate = slashParts.length ? slashParts[slashParts.length - 1] : raw;
            const beforeColon = candidate.split(':')[0] || candidate;
            const regularOnly = beforeColon.split('|')[0] || beforeColon;
            const clean = regularOnly.split('#')[0].replace(/[^0-9-]/g, '');
            if (/^\d{4}-\d{4}$/.test(clean)) chosen = clean;
        }
        if (!chosen) chosen = fallbackRange;
        const [startHHMM, endHHMM] = chosen.split('-');
        const startMin = (parseInt(startHHMM.slice(0, 2), 10) * 60) + parseInt(startHHMM.slice(2, 4), 10);
        const endMin = (parseInt(endHHMM.slice(0, 2), 10) * 60) + parseInt(endHHMM.slice(2, 4), 10);
        return {
            startHHMM,
            endHHMM,
            startMin,
            endMin,
            startLabel: `${startHHMM.slice(0, 2)}:${startHHMM.slice(2, 4)}`,
            endLabel: `${endHHMM.slice(0, 2)}:${endHHMM.slice(2, 4)}`,
            tvSession: `${startHHMM}-${endHHMM}:23456`
        };
    }

    function getCachedSpec(symbol) {
        if (!symbol || !global.FyersSymbolSpec || typeof global.FyersSymbolSpec.getCachedOnly !== 'function') return null;
        return global.FyersSymbolSpec.getCachedOnly(symbol);
    }

    function inferIndianExchange(symbol, spec) {
        if (spec && spec.exchange) return String(spec.exchange).toUpperCase();
        const u = String(symbol || '').toUpperCase().trim();
        if (u.startsWith('MCX:') || /(CRUDE|GOLDM|SILVERM|NATURALGAS)/.test(u)) return 'MCX';
        if (u.startsWith('BSE:') || /(SENSEX|BANKEX)/.test(u)) return 'BSE';
        return 'NSE';
    }

    function getIstClock(nowDate = new Date()) {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: 'Asia/Kolkata',
            hour12: false,
            weekday: 'short',
            hour: '2-digit',
            minute: '2-digit'
        }).formatToParts(nowDate);
        let weekday = '';
        let hour = 0;
        let minute = 0;
        for (const p of parts) {
            if (p.type === 'weekday') weekday = p.value;
            else if (p.type === 'hour') hour = parseInt(p.value, 10) || 0;
            else if (p.type === 'minute') minute = parseInt(p.value, 10) || 0;
        }
        return { weekday, hour, minute, totalMin: (hour * 60) + minute };
    }

    function resolveIndianMarketStatus(symbol, nowDate = new Date()) {
        const spec = getCachedSpec(symbol);
        const exchange = inferIndianExchange(symbol, spec);
        const fallbackRange = exchange === 'MCX' ? '0900-2355' : '0915-1530';
        const rawSess = (spec && (spec.session || spec.expiry_session)) || '';
        const sess = parsePrimarySessionRange(rawSess, fallbackRange);
        const { weekday, totalMin } = getIstClock(nowDate);
        const isWeekend = weekday === 'Sat' || weekday === 'Sun';

        if (isWeekend) {
            return {
                isOpen: false,
                isPreOpen: false,
                session: sess.tvSession,
                timezone: 'Asia/Kolkata',
                market: exchange,
                reason: `Weekend Closed (Opens Mon ${sess.startLabel} IST)`,
                spec
            };
        }

        const isPreOpen = Boolean(spec && spec.allow_pre_open && totalMin >= 540 && totalMin < Math.min(sess.startMin, 548));
        const isOpen = totalMin >= sess.startMin && totalMin < sess.endMin;
        let reason = `Market Open (${sess.startLabel}–${sess.endLabel} IST)`;
        if (isPreOpen) {
            const ind = spec && spec.indicative_price > 0 ? ` · Ind ₹${fmtNumPlain(spec.indicative_price)}` : '';
            reason = `Pre-Open Session (09:00–09:08 IST)${ind}`;
        } else if (!isOpen) {
            reason = totalMin < sess.startMin
                ? `Closed (Opens ${sess.startLabel} IST)`
                : `Closed (Session ended ${sess.endLabel} IST)`;
        }

        return {
            isOpen,
            isPreOpen,
            session: sess.tvSession,
            timezone: 'Asia/Kolkata',
            market: exchange,
            reason,
            spec
        };
    }

    function installMarketStatusHook() {
        const orig = global.getMarketStatus;
        if (typeof orig !== 'function' || orig._fyersSpecWrapped) return;
        const wrapped = function (symbol) {
            if (isIndianTickerName(symbol)) {
                return resolveIndianMarketStatus(symbol);
            }
            return orig.call(this, symbol);
        };
        wrapped._fyersSpecWrapped = true;
        global._origGetMarketStatus = orig;
        global.getMarketStatus = wrapped;
    }

    function resolveTvIndianSymbolInfo(symbolInfo) {
        if (!symbolInfo || typeof symbolInfo !== 'object') return symbolInfo;
        const key = symbolInfo.full_name || symbolInfo.ticker || symbolInfo.name;
        const spec = getCachedSpec(key);
        if (!spec) {
            if (isIndianTickerName(key) && global.FyersSymbolSpec && typeof global.FyersSymbolSpec.ensureSymbolSpec === 'function') {
                global.FyersSymbolSpec.ensureSymbolSpec(key).catch(() => {});
            }
            return symbolInfo;
        }
        const exch = inferIndianExchange(key, spec);
        const sess = parsePrimarySessionRange(spec.session || spec.expiry_session, exch === 'MCX' ? '0900-2355' : '0915-1530');
        const bare = String(symbolInfo.name || key).split(':').pop().toUpperCase();
        let tvType = symbolInfo.type || 'stock';
        if (spec.is_spot_index || bare.endsWith('-INDEX')) tvType = 'index';
        else if (bare.endsWith('FUT')) tvType = 'futures';
        else if (/(CE|PE)$/.test(bare)) tvType = 'option';

        return {
            ...symbolInfo,
            description: spec.description || spec.display_format_mob || symbolInfo.description,
            exchange: exch,
            listed_exchange: exch,
            type: tvType,
            session: sess.tvSession || symbolInfo.session,
            minmov: Number(spec.minmov) > 0 ? Number(spec.minmov) : symbolInfo.minmov,
            pricescale: Number(spec.price_scale) > 0 ? Number(spec.price_scale) : symbolInfo.pricescale
        };
    }

    function resolveTradeVolumeSpec(symbol, activeKey = null) {
        const clean = String(symbol || '').split(':').pop().toUpperCase().trim();
        const spec = getCachedSpec(symbol);
        if (!spec) {
            return { symbol: clean, min_lot: 1, max_lot: 100000, lot_step: 1, vol_precision: 0, is_spot_index: false };
        }
        const isSpot = Boolean(spec.is_spot_index);
        // Spot index (lot_size=0) keeps lot=1 in Paper CFD mode, blocked separately for live Fyers.
        const step = isSpot ? 1 : Math.max(1, Number(spec.lot_size || spec.min_lot || 1));
        return {
            symbol: clean,
            min_lot: step,
            max_lot: 1000000,
            lot_step: step,
            vol_precision: 0,
            raw_lot_size: spec.raw_lot_size,
            qty_freeze: spec.qty_freeze || 0,
            tick_size: spec.tick_size || 0.05,
            lower_circuit: spec.lower_circuit || 0,
            upper_circuit: spec.upper_circuit || 0,
            is_spot_index: isSpot,
            underlying_ticker: spec.underlying_ticker || '',
            description: spec.description || '',
            source: spec.source || '',
            activeKey
        };
    }

    function getIndianTickSize(symbol) {
        const spec = getCachedSpec(symbol);
        if (spec && Number(spec.tick_size) > 0) return Number(spec.tick_size);
        return 0.05;
    }

    function getIndianTradeAvailability(symbol, activeKey) {
        if (activeKey === 'fyers') {
            const spec = getCachedSpec(symbol);
            if (spec && spec.is_spot_index) {
                const targetHint = spec.has_futures || spec.has_options ? 'open Futures or Options' : 'select a tradable contract';
                return {
                    enabled: false,
                    reasonCode: 'spot_index',
                    reason: `Spot index (${spec.show_name || spec.symbol}) is view-only on Fyers — ${targetHint}.`
                };
            }
        }
        return null;
    }

    function formatSpecTooltip(spec, baseText = '') {
        if (!spec) return baseText;
        const parts = [];
        if (spec.description) parts.push(spec.description);
        if (spec.is_spot_index) {
            parts.push('Spot Index (View Only on Fyers)');
        } else if (spec.lot_size > 1) {
            parts.push(`Lot ${fmtNumPlain(spec.lot_size)}${spec.qty_mul > 1 ? ` ×${spec.qty_mul}` : ''}`);
        }
        if (spec.tick_size > 0) parts.push(`Tick ${spec.tick_size}`);
        if (spec.qty_freeze > 0) parts.push(`Freeze ${fmtNumPlain(spec.qty_freeze)}`);
        if (spec.lower_circuit > 0 && spec.upper_circuit > 0) {
            parts.push(`Circuit ${fmtNumPlain(spec.lower_circuit)}–${fmtNumPlain(spec.upper_circuit)}`);
        }
        if (spec.oi > 0) parts.push(`OI ${fmtCompactNum(spec.oi)}`);
        if (spec.display_format_mob && spec.expiry_date) parts.push(`Exp ${spec.display_format_mob}`);
        if (spec.asm_gsm_val) parts.push(`⚠ ${spec.asm_gsm_val}`);
        if (spec.cautionary_msg) parts.push(`⚠ ${spec.cautionary_msg}`);
        const summary = parts.join(' · ');
        if (!baseText) return summary;
        return summary ? `${baseText}\n${summary}` : baseText;
    }

    function formatCompactBadgeMeta(spec) {
        if (!spec) return '';
        const chips = [];
        if (spec.is_spot_index) chips.push('Index');
        else if (spec.lot_size > 1) chips.push(`Lot ${spec.lot_size}`);
        if (spec.tick_size > 0 && spec.tick_size !== 0.05) chips.push(`Tick ${spec.tick_size}`);
        if (spec.qty_freeze > 0) chips.push(`Frz ${fmtCompactNum(spec.qty_freeze)}`);
        if (spec.asm_gsm_val) chips.push(spec.asm_gsm_val);
        return chips.join(' · ');
    }

    function queueWatchlistSpecBatch(symbol) {
        if (!symbol || !global.FyersSymbolSpec || typeof global.FyersSymbolSpec.ensureMultiSymbolSpecs !== 'function') return;
        const u = String(symbol).toUpperCase().trim();
        if (!u || getCachedSpec(u)) return;
        if (typeof global.FyersSymbolSpec.isAttemptedToday === 'function' && global.FyersSymbolSpec.isAttemptedToday(u)) return;
        _queuedBatchSyms.add(u);
        if (_batchTimer) return;
        _batchTimer = setTimeout(() => {
            _batchTimer = null;
            const list = Array.from(_queuedBatchSyms).slice(0, 25);
            _queuedBatchSyms.clear();
            if (list.length) global.FyersSymbolSpec.ensureMultiSymbolSpecs(list).catch(() => {});
        }, 120);
    }

    function buildWatchlistIndianAvailability(rawSymbol, ctx = {}) {
        const sym = String(rawSymbol || '').toUpperCase().trim();
        if (!isIndianTickerName(sym)) return null;

        const spec = getCachedSpec(sym);
        if (!spec) queueWatchlistSpecBatch(sym);

        const exch = inferIndianExchange(sym, spec);
        const mkt = resolveIndianMarketStatus(sym);
        const symDesc = (spec && (spec.description || spec.show_name)) || ctx.fallbackDesc || sym.split(':').pop();
        const isFyersConn = Boolean(ctx.isFyersConnected);
        const isChartActive = Boolean(ctx.isChartActive);
        const hasLocalDb = Boolean(global.db);

        if (isFyersConn || isChartActive) {
            const stateLabel = mkt.isPreOpen ? 'Pre-Open' : (mkt.isOpen ? 'Open' : 'Closed');
            const color = mkt.isOpen ? '#089981' : (mkt.isPreOpen ? '#2962ff' : '#ff9800');
            const dotClass = mkt.isOpen ? 'dot-open' : (mkt.isPreOpen ? 'dot-local' : 'dot-closed');
            const baseTip = `${mkt.isOpen ? '✓' : '⏸'} ${exch}: ${stateLabel} · ${mkt.reason}`;
            return {
                status: mkt.isOpen ? 'open' : 'closed',
                broker: 'FYERS',
                badgeText: exch,
                description: symDesc,
                color,
                dotClass,
                tooltip: formatSpecTooltip(spec, baseTip),
                icon: spec ? spec.icon : ''
            };
        }

        if (hasLocalDb) {
            return {
                status: 'local',
                broker: 'DUCKDB',
                badgeText: exch,
                description: symDesc,
                color: '#2962ff',
                dotClass: 'dot-local',
                tooltip: formatSpecTooltip(spec, `ℹ ${exch}: Local Historical Data (DuckDB)`),
                icon: spec ? spec.icon : ''
            };
        }

        return null;
    }

    function enrichBrokerPanelSlot(slot, { brokerKey } = {}) {
        if (!slot || (brokerKey !== 'fyers' && brokerKey !== 'paper')) return;
        const cells = slot.querySelectorAll('tr[data-symbol] td[data-col="sym"]');
        cells.forEach((td) => {
            const tr = td.closest('tr[data-symbol]');
            const sym = tr ? tr.getAttribute('data-symbol') : '';
            if (!sym || !isIndianTickerName(sym)) return;
            const spec = getCachedSpec(sym);
            if (!spec) return;
            const fullTip = formatSpecTooltip(spec);
            if (fullTip) td.setAttribute('title', fullTip);
            const metaText = formatCompactBadgeMeta(spec);
            if (metaText && !td.querySelector('.tv-fyers-spec-meta')) {
                const div = global.document.createElement('div');
                div.className = 'tv-fyers-spec-meta';
                div.style.cssText = 'font-size:10px;opacity:0.68;margin-top:1px;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:240px;';
                div.textContent = metaText;
                td.appendChild(div);
            }
        });
    }

    function refreshSubscribers() {
        try {
            if (global.WatchlistUI && typeof global.WatchlistUI.renderSymbolRows === 'function') {
                global.WatchlistUI.renderSymbolRows();
                if (typeof global.WatchlistUI.updateHeaderStats === 'function') global.WatchlistUI.updateHeaderStats();
            }
        } catch (_) {}
        try {
            const tui = global.TradeUIInstance;
            if (tui && isIndianTickerName(tui.currentSymbol)) {
                tui._syncDefaultLotsForSymbol?.(tui.currentSymbol, { onlyIfAuto: true, fetchIfMissing: false });
                tui.renderOnChartWidget?.();
                if (tui.isOrderTicketOpen) tui.renderSideOrderTicket?.();
            }
        } catch (_) {}
        try {
            const bp = global.TVBrokerPanel;
            if (bp && typeof bp.scheduleRefresh === 'function') {
                bp.scheduleRefresh('fyers');
                bp.scheduleRefresh('paper');
            }
        } catch (_) {}
    }

    installMarketStatusHook();
    if (typeof global.addEventListener === 'function') {
        global.addEventListener('fyers_symbol_specs_updated', refreshSubscribers);
    }

    global.FyersUiSpecs = {
        isIndianTickerName,
        parsePrimarySessionRange,
        resolveIndianMarketStatus,
        resolveTvIndianSymbolInfo,
        resolveTradeVolumeSpec,
        getIndianTickSize,
        getIndianTradeAvailability,
        formatSpecTooltip,
        formatCompactBadgeMeta,
        buildWatchlistIndianAvailability,
        enrichBrokerPanelSlot,
        installMarketStatusHook
    };
})(typeof window !== 'undefined' ? window : globalThis);
