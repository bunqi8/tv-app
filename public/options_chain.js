
let expiries = []; // { dateStr, folderPath, dateObj, monthLabel, day, year }
let currentExpiry = null;
let modalOverlay = null;

function _getSyncManager() {
    if (window.TVSyncManager && typeof window.TVSyncManager.getAllExpiries === 'function') {
        return window.TVSyncManager;
    }
    if (window.SyncManager && typeof window.SyncManager.getAllExpiries === 'function') {
        return window.SyncManager;
    }
    return null;
}

function _waitForSyncManager(timeoutMs = 15000) {
    const existing = _getSyncManager();
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
        let done = false;
        let pollId = null;
        let timeoutId = null;
        const finish = (val) => {
            if (done) return;
            done = true;
            if (pollId) clearInterval(pollId);
            if (timeoutId) clearTimeout(timeoutId);
            window.removeEventListener('tv_sync_manager_ready', onReady);
            resolve(val);
        };
        const onReady = () => {
            const sm = _getSyncManager();
            if (sm) finish(sm);
        };
        window.addEventListener('tv_sync_manager_ready', onReady);
        pollId = setInterval(onReady, 40);
        timeoutId = setTimeout(() => finish(_getSyncManager()), timeoutMs);
    });
}

function getBaseTickerFromSymbol(symbol, possibleList) {
    if (!symbol || !possibleList || !possibleList.length) return (possibleList && possibleList[0]) || '';
    let sym = symbol.replace(/^[A-Z]+:/, '').toUpperCase();
    
    // Check specific known prefixes (specific first, general last)
    if (sym.startsWith('FINNIFTY')) {
        let m = possibleList.find(p => p.includes('FINNIFTY'));
        if (m) return m;
    }
    if (sym.startsWith('BANKNIFTY') || sym.startsWith('NIFTYBANK')) {
        let m = possibleList.find(p => p.includes('NIFTYBANK') || p.includes('BANKNIFTY'));
        if (m) return m;
    }
    if (sym.startsWith('MIDCPNIFTY')) {
        let m = possibleList.find(p => p.includes('MIDCPNIFTY'));
        if (m) return m;
    }
    if (sym.startsWith('NIFTYNXT50')) {
        let m = possibleList.find(p => p.includes('NIFTYNXT50'));
        if (m) return m;
    }
    if (sym.startsWith('NIFTY50') || sym.startsWith('NIFTY')) {
        let m = possibleList.find(p => p.includes('NIFTY50') || p.includes('_NIFTY_') || p.endsWith('_NIFTY'));
        if (m) return m;
    }
    if (sym.startsWith('SENSEX')) {
        let m = possibleList.find(p => p.includes('SENSEX'));
        if (m) return m;
    }
    if (sym.startsWith('BANKEX')) {
        let m = possibleList.find(p => p.includes('BANKEX'));
        if (m) return m;
    }
    if (sym.startsWith('CRUDEOILM')) {
        let m = possibleList.find(p => p.includes('CRUDEOILM'));
        if (m) return m;
    }
    if (sym.startsWith('CRUDEOIL')) {
        let m = possibleList.find(p => p.includes('CRUDEOIL') && !p.includes('CRUDEOILM'));
        if (m) return m;
    }
    if (sym.startsWith('NATGASMINI')) {
        let m = possibleList.find(p => p.includes('NATGASMINI'));
        if (m) return m;
    }
    if (sym.startsWith('NATURALGAS')) {
        let m = possibleList.find(p => p.includes('NATURALGAS'));
        if (m) return m;
    }
    if (sym.startsWith('GOLDM')) {
        let m = possibleList.find(p => p.includes('GOLDM'));
        if (m) return m;
    }
    if (sym.startsWith('GOLD')) {
        let m = possibleList.find(p => p.includes('GOLD') && !p.includes('GOLDM'));
        if (m) return m;
    }
    if (sym.startsWith('SILVERM')) {
        let m = possibleList.find(p => p.includes('SILVERM'));
        if (m) return m;
    }
    if (sym.startsWith('SILVER')) {
        let m = possibleList.find(p => p.includes('SILVER') && !p.includes('SILVERM'));
        if (m) return m;
    }
    
    let basePrefix = sym.split('-')[0].replace(/\d.*$/, '');
    let found = possibleList.find(p => {
        let cleanP = p.replace('NSE_', '').replace('BSE_', '').replace('MCX_', '').replace('_INDEX', '');
        return cleanP === basePrefix;
    });
    return found || possibleList[0];
}
window.getBaseTickerFromSymbol = getBaseTickerFromSymbol;

const style = document.createElement('style');
style.innerHTML = `
    .oc-backdrop { position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; background: rgba(0,0,0,0.4); z-index: 1000; display: none; align-items: center; justify-content: center; }
    .oc-modal { background: #ffffff; width: 800px; max-height: 85vh; border-radius: 8px; box-shadow: 0 4px 24px rgba(0,0,0,0.15); display: flex; flex-direction: column; overflow: hidden; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
    
    .oc-header { flex-shrink: 0; padding: 16px 24px; border-bottom: 1px solid #e0e3eb; display: flex; justify-content: space-between; align-items: center; }
    .oc-title { font-size: 20px; font-weight: 600; color: #131722; display: flex; align-items: center; gap: 12px; }
    .oc-close { cursor: pointer; color: #787b86; transition: color 0.2s; display: flex; align-items: center; justify-content: center; }
    .oc-close:hover { color: #131722; }
    
    .oc-strip-wrapper { position: relative; width: 100%; min-width: 0; display: flex; align-items: center; }
    .oc-expiries-strip { flex: 1 1 auto; min-width: 0; display: flex; overflow-x: auto; overflow-y: hidden; padding: 16px 24px 10px 24px; border-bottom: 1px solid #e0e3eb; align-items: center; gap: 16px; min-height: 60px; scrollbar-width: thin; scrollbar-color: rgba(120, 123, 134, 0.25) transparent; scroll-behavior: smooth; -webkit-overflow-scrolling: touch; cursor: grab; }
    .oc-base-strip { flex: 1 1 auto; min-width: 0; display: flex; overflow-x: auto; overflow-y: hidden; padding: 12px 24px 8px 24px; gap: 8px; border-bottom: 1px solid #f0f3fa; scrollbar-width: thin; scrollbar-color: rgba(120, 123, 134, 0.25) transparent; scroll-behavior: smooth; -webkit-overflow-scrolling: touch; cursor: grab; }
    .oc-expiries-strip::-webkit-scrollbar, .oc-base-strip::-webkit-scrollbar { height: 4px; }
    .oc-expiries-strip::-webkit-scrollbar-track, .oc-base-strip::-webkit-scrollbar-track { background: transparent; }
    .oc-expiries-strip::-webkit-scrollbar-thumb, .oc-base-strip::-webkit-scrollbar-thumb { background: rgba(120, 123, 134, 0.25); border-radius: 4px; }
    .oc-expiries-strip::-webkit-scrollbar-thumb:hover, .oc-base-strip::-webkit-scrollbar-thumb:hover { background: rgba(120, 123, 134, 0.45); }
    .oc-base-btn { flex-shrink: 0; white-space: nowrap; padding: 6px 12px; font-size: 14px; font-weight: 500; color: #787b86; cursor: pointer; border-radius: 4px; transition: 0.1s; border: none; background: transparent; user-select: none; }
    .oc-base-btn:hover { background: #f0f3fa; color: #131722; }
    .oc-base-btn.active { color: #2962FF; background: #e3f2fd; }
    .oc-scroll-btn { position: absolute; top: 50%; transform: translateY(-50%); z-index: 10; width: 26px; height: 26px; border-radius: 50%; background: rgba(255, 255, 255, 0.95); border: 1px solid #d1d4dc; box-shadow: 0 2px 6px rgba(0,0,0,0.15); display: none; align-items: center; justify-content: center; cursor: pointer; color: #131722; font-size: 16px; font-weight: 700; line-height: 1; padding: 0; transition: background 0.15s, transform 0.15s, box-shadow 0.15s; }
    .oc-scroll-btn:hover { background: #f0f3fa; transform: translateY(-50%) scale(1.1); box-shadow: 0 3px 8px rgba(0,0,0,0.22); }
    .oc-scroll-btn.oc-scroll-left { left: 4px; }
    .oc-scroll-btn.oc-scroll-right { right: 4px; }
    
    .oc-month-group { display: flex; flex-direction: column; align-items: center; gap: 8px; }
    .oc-month-label { font-size: 12px; color: #131722; font-weight: 500; min-height: 14px; margin-bottom: 2px; }
    .oc-days-row { display: flex; gap: 4px; }
    
    .oc-expiry, .oc-btn-native { padding: 4px 10px; border-radius: 6px; border: none; background: #f0f3fa; cursor: pointer; font-size: 13px; color: #131722; font-weight: 500; transition: background 0.2s; }
    .oc-expiry:hover, .oc-btn-native:hover { background: #e0e3eb; }
    .oc-expiry.active { background: #2a2e39; color: white; }
    .oc-expiry.disabled { opacity: 0.5; cursor: not-allowed; background: #f0f3fa; color: #787b86; text-decoration: line-through; pointer-events: none; }
    @keyframes actionPulse {
        0% { box-shadow: 0 0 0 0 rgba(255, 111, 0, 0.4); }
        70% { box-shadow: 0 0 0 5px rgba(255, 111, 0, 0); }
        100% { box-shadow: 0 0 0 0 rgba(255, 111, 0, 0); }
    }
    .oc-expiry.golden-missing { opacity: 0.95; cursor: pointer; pointer-events: none; text-decoration: none; background: linear-gradient(135deg, #fff3e0 0%, #ffe0b2 100%); color: #e65100; border: 1px dashed #ffb300; animation: actionPulse 2s infinite; font-weight: 600; }
    
    .oc-expiry.golden-ready { background: linear-gradient(135deg, #e8f5e9 0%, #c8e6c9 100%); color: #1b5e20; border: 1px solid #81c784; font-weight: 600; }
    .oc-expiry.golden-ready:hover { background: linear-gradient(135deg, #c8e6c9 0%, #a5d6a7 100%); }
    .oc-expiry.golden-ready.active { background: linear-gradient(135deg, #2e7d32 0%, #1b5e20 100%); color: white; border-color: #1b5e20; }
    
    .oc-expiry.live-target { pointer-events: auto !important; background: linear-gradient(135deg, #e3f2fd 0%, #bbdefb 100%) !important; color: #0d47a1 !important; border: 1px solid #2196f3 !important; font-weight: 600; box-shadow: 0 0 5px rgba(33, 150, 243, 0.4); animation: pulseLive 2s infinite !important; }
    
    @keyframes pulseLive {
        0% { box-shadow: 0 0 0 0 rgba(33, 150, 243, 0.4); }
        70% { box-shadow: 0 0 0 6px rgba(33, 150, 243, 0); }
        100% { box-shadow: 0 0 0 0 rgba(33, 150, 243, 0); }
    }
    
    .status-dot-missing { display: inline-block; width: 8px; height: 8px; background: #ff6f00; border-radius: 50%; margin-left: 6px; animation: actionPulse 2s infinite; vertical-align: middle; }
    .status-dot-ready { display: inline-block; width: 8px; height: 8px; background: #4caf50; border-radius: 50%; margin-left: 6px; vertical-align: middle; }
    .oc-table-top-header { flex-shrink: 0; display: flex; padding: 12px 0 4px 0; font-size: 13px; font-weight: 600; color: #131722; }
    .oc-table-header { flex-shrink: 0; display: flex; padding: 4px 0 12px 0; border-bottom: 1px solid #e0e3eb; font-size: 12px; color: #787b86; }
    .oc-col { flex: 1; text-align: center; }
    
    .oc-table-body { flex-grow: 1; overflow-y: auto; font-size: 13px; color: #131722; position: relative; padding-bottom: 40px;}
    .oc-row { display: flex; padding: 0; border-bottom: 1px solid #f0f3fa; }
    
    .oc-cell { flex: 1; padding: 14px 0; text-align: center; cursor: pointer; transition: background 0.1s; position: relative; }
    
    .call-cell:hover, .put-cell:hover { background: #f0f3fa; }
    .call-cell:hover::after { content: ''; position: absolute; right: 0; top: 50%; transform: translateY(-50%); border-top: 5px solid transparent; border-bottom: 5px solid transparent; border-left: 5px solid #d1d4dc; }
    .put-cell:hover::before { content: ''; position: absolute; left: 0; top: 50%; transform: translateY(-50%); border-top: 5px solid transparent; border-bottom: 5px solid transparent; border-right: 5px solid #d1d4dc; }
    
    .strike-cell { font-weight: 500; cursor: default; background: #fafafc; }
    .strike-cell:hover { color: #131722; }
    
    .oc-cell.itm { background-color: #fff4e6; }
    .oc-cell.itm:hover { background-color: #f0e6d2; }
    
    .oc-cell.active { background-color: #e3f2fd; color: #131722; }
    
    .atm-row { position: relative; width: 100%; height: 0; display: flex; justify-content: center; align-items: center; z-index: 2; }
    .atm-line { position: absolute; width: 100%; height: 1px; background-color: #131722; top: 0; left: 0; }
    .atm-marker { background: #131722; color: white; font-size: 11px; padding: 3px 6px; border-radius: 4px; font-weight: 600; z-index: 3; position: relative; box-shadow: 0 1px 2px rgba(0,0,0,0.2); }

    /* Mobile Responsive Optimization */
    @media (max-width: 768px) {
        .oc-scroll-btn { display: none !important; }
        .oc-backdrop { padding: 0 !important; align-items: stretch !important; justify-content: stretch !important; }
        .oc-modal { width: 100vw !important; height: 100vh !important; max-width: 100vw !important; max-height: 100vh !important; border-radius: 0 !important; }
        .oc-header { padding: 12px 16px !important; }
        .oc-title { font-size: 16px !important; }
        .oc-expiries-strip { padding: 10px 14px !important; gap: 10px !important; min-height: 48px !important; }
        .oc-base-strip { padding: 8px 14px 0 14px !important; }
        .oc-cell { padding: 10px 0 !important; font-size: 12px !important; }
    }
`;
document.head.appendChild(style);

function enableHorizontalScrollAndDrag(el, leftBtn = null, rightBtn = null) {
    if (!el || el._hasScrollAttached) return;
    el._hasScrollAttached = true;

    // 1. Mouse wheel translation: translates vertical wheel scroll (deltaY) into horizontal scrolling
    el.addEventListener('wheel', (e) => {
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (delta !== 0 && el.scrollWidth > el.clientWidth) {
            el.scrollLeft += delta;
            e.preventDefault();
            updateScrollButtons();
        }
    }, { passive: false });

    // 2. Desktop Click-and-Drag Panning (Touch-like experience on mouse desktop)
    let isDown = false;
    let startX = 0;
    let scrollLeft = 0;
    let dragDistance = 0;

    el.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        isDown = true;
        dragDistance = 0;
        startX = e.pageX - el.offsetLeft;
        scrollLeft = el.scrollLeft;
    });

    window.addEventListener('mousemove', (e) => {
        if (!isDown) return;
        const x = e.pageX - el.offsetLeft;
        const walk = (x - startX) * 1.25;
        dragDistance += Math.abs(walk);
        if (dragDistance > 4) {
            el.style.cursor = 'grabbing';
            el.style.userSelect = 'none';
        }
        el.scrollLeft = scrollLeft - walk;
        updateScrollButtons();
    });

    const endDrag = () => {
        if (!isDown) return;
        isDown = false;
        el.style.cursor = 'grab';
        el.style.removeProperty('user-select');
    };

    window.addEventListener('mouseup', endDrag);

    // Suppress child button clicks if user dragged more than 6px
    el.addEventListener('click', (e) => {
        if (dragDistance > 6) {
            e.preventDefault();
            e.stopPropagation();
            dragDistance = 0;
        }
    }, true);

    // 3. Scroll Buttons (Left / Right)
    function updateScrollButtons() {
        if (!leftBtn || !rightBtn) return;
        const maxScroll = el.scrollWidth - el.clientWidth;
        if (maxScroll <= 4) {
            leftBtn.style.display = 'none';
            rightBtn.style.display = 'none';
            return;
        }
        leftBtn.style.display = el.scrollLeft > 6 ? 'flex' : 'none';
        rightBtn.style.display = el.scrollLeft < (maxScroll - 6) ? 'flex' : 'none';
    }

    el._updateScrollButtons = updateScrollButtons;

    if (leftBtn && rightBtn) {
        leftBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            el.scrollBy({ left: -220, behavior: 'smooth' });
        });
        rightBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            el.scrollBy({ left: 220, behavior: 'smooth' });
        });
        el.addEventListener('scroll', updateScrollButtons, { passive: true });
        if (window.ResizeObserver) {
            const ro = new ResizeObserver(updateScrollButtons);
            ro.observe(el);
        }
        setTimeout(updateScrollButtons, 150);
    }
}

function buildModal() {
    modalOverlay = document.createElement('div');
    modalOverlay.className = 'oc-backdrop';
    modalOverlay.innerHTML = `
        <div class="oc-modal">
            <div class="oc-header">
                <div class="oc-title">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="margin-right: -4px;"><path d="M15 18l-6-6 6-6"/></svg>
                    NIFTY Options
                </div>
                <div style="display:flex; align-items:center; gap: 8px; margin-left: auto; margin-right: 24px;">
                    <button class="oc-btn-native" id="btn_index" onclick="window.loadSymbol('NIFTY50-INDEX')">Index</button>
                    <button class="oc-btn-native" id="btn_futures" style="display:none;" onclick="">Futures</button>
                </div>
                <div class="oc-close" onclick="window.closeOptionsChainModal()">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                </div>
            </div>
            <div class="oc-strip-wrapper">
                <button class="oc-scroll-btn oc-scroll-left" id="oc_base_scroll_left" type="button" aria-label="Scroll left">‹</button>
                <div class="oc-base-strip" id="oc_base_strip"></div>
                <button class="oc-scroll-btn oc-scroll-right" id="oc_base_scroll_right" type="button" aria-label="Scroll right">›</button>
            </div>
            <div class="oc-strip-wrapper">
                <button class="oc-scroll-btn oc-scroll-left" id="oc_exp_scroll_left" type="button" aria-label="Scroll left">‹</button>
                <div class="oc-expiries-strip" id="oc_expiries_strip">
                    <span style="font-size:13px; color:#787b86;">Loading expiries...</span>
                </div>
                <button class="oc-scroll-btn oc-scroll-right" id="oc_exp_scroll_right" type="button" aria-label="Scroll right">›</button>
            </div>
            <div class="oc-table-top-header">
                <div class="oc-col">Calls</div>
                <div class="oc-col"></div>
                <div class="oc-col">Puts</div>
            </div>
            <div class="oc-table-header">
                <div class="oc-col">Symbol</div>
                <div class="oc-col">↑ Strike</div>
                <div class="oc-col">Symbol</div>
            </div>
            <div class="oc-table-body" id="oc_table_body">
                <!-- Rows injected here -->
            </div>
        </div>
`;
    document.body.appendChild(modalOverlay);

    const baseStrip = modalOverlay.querySelector('#oc_base_strip');
    const baseLeftBtn = modalOverlay.querySelector('#oc_base_scroll_left');
    const baseRightBtn = modalOverlay.querySelector('#oc_base_scroll_right');
    enableHorizontalScrollAndDrag(baseStrip, baseLeftBtn, baseRightBtn);

    const expStrip = modalOverlay.querySelector('#oc_expiries_strip');
    const expLeftBtn = modalOverlay.querySelector('#oc_exp_scroll_left');
    const expRightBtn = modalOverlay.querySelector('#oc_exp_scroll_right');
    enableHorizontalScrollAndDrag(expStrip, expLeftBtn, expRightBtn);
    
    modalOverlay.addEventListener('click', (e) => {
        if (e.target === modalOverlay) window.closeOptionsChainModal();
    });
}

window.CSV_EXPIRIES_CACHE = window.CSV_EXPIRIES_CACHE || {};
window._csv_fetching = window._csv_fetching || {};

async function fetchCsvExpiries(baseTicker) {
    if (window.CSV_EXPIRIES_CACHE[baseTicker] && window.CSV_EXPIRIES_CACHE[baseTicker].length > 0) {
        return window.CSV_EXPIRIES_CACHE[baseTicker];
    }
    if (window._csv_fetching[baseTicker]) return []; // prevent concurrent fetches
    
    window._csv_fetching[baseTicker] = true;
    try {
        const sm = await _waitForSyncManager();
        if (!sm) return [];
        let csvExpiries = await sm.getCsvExpiries(baseTicker);
        if (!csvExpiries || csvExpiries.length === 0) {
            // Fallback: force fetch if missing in IndexedDB
            await sm.syncCsvExpiries([baseTicker]);
            csvExpiries = await sm.getCsvExpiries(baseTicker);
        }
        if (csvExpiries && csvExpiries.length > 0) {
            const dateMap = new Map();
            for (const item of csvExpiries) {
                const existing = dateMap.get(item.dateStr);
                if (!existing || item.dateObjValue > existing.dateObjValue) {
                    dateMap.set(item.dateStr, item);
                }
            }
            csvExpiries = Array.from(dateMap.values()).sort((a,b) => a.dateObjValue - b.dateObjValue);
        }
        window.CSV_EXPIRIES_CACHE[baseTicker] = csvExpiries || [];
        window._csv_fetching[baseTicker] = false;
        return window.CSV_EXPIRIES_CACHE[baseTicker];
    } catch(e) {
        window._csv_fetching[baseTicker] = false;
        return [];
    }
}

window.openOptionsChainModal = function() {
    const iframe = document.querySelector('iframe[id^="tradingview_"]');
    if (iframe) {
        const doc = iframe.contentDocument || iframe.contentWindow.document;
        const btn = doc.getElementById('btn-option-chain-real');
        if (btn) btn.classList.add('isActive-GwQQdU8S', 'isActive');
    }
    if (!modalOverlay) buildModal();
    modalOverlay.style.display = 'flex';
    
    // Auto-detect Base Ticker from current chart symbol
    try {
        let chartSym = window.tvWidget ? window.tvWidget.activeChart().symbol() : '';
        if (expiries && expiries.length > 0) {
            const possible = [...new Set(expiries.map(e => e.baseTicker))];
            let found = getBaseTickerFromSymbol(chartSym, possible);
            if (found && window.ACTIVE_BASE_TICKER !== found) {
                window.ACTIVE_BASE_TICKER = found;
                currentExpiry = null; // force re-selection
            }
        }
    } catch(e) {}

    // Ensure currentExpiry belongs to the active base ticker
    if (currentExpiry && currentExpiry.baseTicker !== window.ACTIVE_BASE_TICKER) {
        currentExpiry = null;
    }

    let targetExpiry = currentExpiry;
    
    // Auto-detect expiry from current chart symbol if it is an option contract
    try {
        const symbol = window.tvWidget ? window.tvWidget.activeChart().symbol() : '';
        const matchMonthly = symbol.match(/^[A-Z]+(\d{2})([A-Z]{3})(\d{3,6})[CP]E/);
        const matchWeekly = symbol.match(/^[A-Z]+(\d{2})([1-9OND])(\d{2})(\d{3,6})[CP]E/);
        if (matchMonthly) {
            let y = matchMonthly[1];
            let mStr = matchMonthly[2]; // e.g. OCT
            const filteredExpiries = expiries.filter(e => e.baseTicker === window.ACTIVE_BASE_TICKER);
            const found = filteredExpiries.find(e => {
                const emCode = e.expiryCode || (e.monthLabel ? e.monthLabel.toUpperCase().slice(0, 3) : '');
                return emCode === mStr && e.dateStr && e.dateStr.startsWith(`20${y}`);
            });
            if (found) targetExpiry = found;
        } else if (matchWeekly) {
            let y = matchWeekly[1];
            let mStr = matchWeekly[2];
            let d = matchWeekly[3];
            
            let m = mStr;
            if (mStr === 'O') m = '10';
            else if (mStr === 'N') m = '11';
            else if (mStr === 'D') m = '12';
            else m = mStr.padStart(2, '0');
            
            let symDateStr = `20${y}${m}${d}`;
            const filteredExpiries = expiries.filter(e => e.baseTicker === window.ACTIVE_BASE_TICKER);
            const found = filteredExpiries.find(e => e.dateStr === symDateStr);
            if (found) targetExpiry = found;
        }
    } catch(e) {}
    
    if (expiries.length === 0) {
        fetchExpiries();
    } else if (targetExpiry) {
        selectExpiry(targetExpiry);
    } else {
        // Fallback to most recent expiry for the active base ticker
        const filtered = expiries.filter(e => e.baseTicker === window.ACTIVE_BASE_TICKER);
        if (filtered.length > 0) selectExpiry(filtered[filtered.length - 1]);
    }
    
    // Smoothly scroll the active tab into view and update scroll buttons after rendering
    setTimeout(() => {
        const activeTab = document.querySelector('#oc_base_strip .oc-base-btn.active');
        if (activeTab) {
            activeTab.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        }
        const baseStrip = document.getElementById('oc_base_strip');
        const expStrip = document.getElementById('oc_expiries_strip');
        if (baseStrip && baseStrip._updateScrollButtons) baseStrip._updateScrollButtons();
        if (expStrip && expStrip._updateScrollButtons) expStrip._updateScrollButtons();
    }, 100);
};

window.closeOptionsChainModal = function() {
    const iframe = document.querySelector('iframe[id^="tradingview_"]');
    if (iframe) {
        const doc = iframe.contentDocument || iframe.contentWindow.document;
        const btn = doc.getElementById('btn-option-chain-real');
        if (btn) btn.classList.remove('isActive-GwQQdU8S', 'isActive');
    }
    if (modalOverlay) modalOverlay.style.display = 'none';
};

async function fetchExpiries() {
    try {
        const sm = await _waitForSyncManager();
        if (!sm) return;
        const cached = await sm.getAllExpiries();
        if (cached && cached.length > 0) {
            expiries = cached.sort((a,b) => a.dateObjValue - b.dateObjValue);
            window.HF_EXPIRIES = expiries;
            updateExpiryStrip();
            if (!currentExpiry) { const f = expiries.filter(e => e.baseTicker === window.ACTIVE_BASE_TICKER); if (f.length > 0) selectExpiry(f[f.length - 1]); }
        }
        
        // Wait for the sync that was already started by cache.js on page load
        if (sm._syncPromise) {
            await sm._syncPromise;
        }
        
        const fresh = await sm.getAllExpiries();
        expiries = fresh.sort((a,b) => a.dateObjValue - b.dateObjValue);
        window.HF_EXPIRIES = expiries;
        
        const possible = [...new Set(window.HF_EXPIRIES.map(e => e.baseTicker))];
        if (!window.ACTIVE_BASE_TICKER && possible.length > 0) {
            let chartSym = 'NIFTY50-INDEX';
            try { 
                if (window.tvWidget) chartSym = window.tvWidget.activeChart().symbol();
                if (chartSym.includes(':')) chartSym = chartSym.split(':')[1];
            } catch(e) {}
            window.ACTIVE_BASE_TICKER = getBaseTickerFromSymbol(chartSym, possible);
        }
        
        updateExpiryStrip();
        
        if (currentExpiry) {
            const updated = expiries.find(e => e.id === currentExpiry.id);
            if (updated && (
                updated.timeStr !== currentExpiry.timeStr || 
                (updated.files && updated.files.length > (currentExpiry.files ? currentExpiry.files.length : 0))
            )) {
                selectExpiry(updated);
            }
        } else if (expiries.length > 0) {
            const f = expiries.filter(e => e.baseTicker === window.ACTIVE_BASE_TICKER); if (f.length > 0) selectExpiry(f[f.length - 1]);
        }
    } catch(e) {
        console.error("Failed to init options chain", e);
    }
}

function updateExpiryStrip() {
    const baseStrip = document.getElementById('oc_base_strip');
    const strip = document.getElementById('oc_expiries_strip');
    if (!strip || !baseStrip) return;
    strip.innerHTML = '';
    baseStrip.innerHTML = '';
    
    let possibleBaseTickers = [...new Set(window.HF_EXPIRIES.map(e => e.baseTicker))];
    const popMap = { 'NIFTY50':1, 'NIFTY':1, 'BANKNIFTY':2, 'SENSEX':3, 'FINNIFTY':4, 'BANKEX':5, 'MIDCPNIFTY':6, 'NIFTYNXT50':7, 'SX50':8 };
    
    // Sort based on popularity
    possibleBaseTickers.sort((a, b) => {
        const baseA = a.replace('NSE_', '').replace('BSE_', '').replace('MCX_', '').replace('_INDEX', '');
        const baseB = b.replace('NSE_', '').replace('BSE_', '').replace('MCX_', '').replace('_INDEX', '');
        return (popMap[baseA] || 99) - (popMap[baseB] || 99) || baseA.localeCompare(baseB);
    });
    
    // Ensure tabs remain in a stable sorted order instead of jumping around.
    
    possibleBaseTickers.forEach(bt => {
        const btn = document.createElement('button');
        btn.id = 'oc-base-btn-' + bt;
        btn.className = `oc-base-btn ${window.ACTIVE_BASE_TICKER === bt ? 'active' : ''}`;
        btn.innerText = bt.replace('NSE_', '').replace('BSE_', '').replace('_INDEX', '').replace('MCX_', '');
        btn.onclick = () => {
            window.ACTIVE_BASE_TICKER = bt;
            const filtered = window.HF_EXPIRIES.filter(e => e.baseTicker === bt);
            updateExpiryStrip();
            if (filtered.length > 0) selectExpiry(filtered[filtered.length - 1]);
        };
        baseStrip.appendChild(btn);
    });

    const filteredExpiries = window.HF_EXPIRIES.filter(e => e.baseTicker === window.ACTIVE_BASE_TICKER);
    
    // Fetch CSV in background if not cached, then re-render
    if (window.ACTIVE_BASE_TICKER && !window.CSV_EXPIRIES_CACHE[window.ACTIVE_BASE_TICKER] && !window._csv_fetching[window.ACTIVE_BASE_TICKER]) {
        fetchCsvExpiries(window.ACTIVE_BASE_TICKER).then(data => {
            if (data && data.length > 0) updateExpiryStrip();
        });
    }

    const csvExpiries = window.CSV_EXPIRIES_CACHE[window.ACTIVE_BASE_TICKER] || [];
    const seenDateStrs = new Set();
    let combined = [];
    
    // Add all downloaded actual expiries first
    for (const exp of filteredExpiries) {
        if (!seenDateStrs.has(exp.dateStr)) {
            seenDateStrs.add(exp.dateStr);
            combined.push(exp);
        }
    }
    
    const now = Date.now();
    let nextFutureDateObj = null;
    for (const ce of csvExpiries) {
        if (ce.dateObjValue > now) {
            nextFutureDateObj = ce.dateObjValue;
            break;
        }
    }
    
    // Add CSV placeholder dummy expiries (deduplicated by dateStr)
    for (const ce of csvExpiries) {
        if (!seenDateStrs.has(ce.dateStr)) {
            if (ce.dateObjValue <= now) {
                seenDateStrs.add(ce.dateStr);
                combined.push(ce);
            } else if (ce.dateObjValue === nextFutureDateObj) {
                seenDateStrs.add(ce.dateStr);
                combined.push(ce);
            }
        }
    }
    
    const csvMap = new Map();
    csvExpiries.forEach(c => csvMap.set(c.dateStr, c));

    for (const exp of combined) {
        exp.isGolden = false;
        const ce = csvMap.get(exp.dateStr);
        if (ce) {
            if (!exp.expiryCode && ce.expiryCode) exp.expiryCode = ce.expiryCode;
            if (!exp.expiryType && ce.expiryType) exp.expiryType = ce.expiryType;
            if (now >= ce.dateObjValue) {
                // Golden period: session ended, within 24 hours of market close
                if (now < (ce.dateObjValue + 86400000)) {
                    exp.isGolden = true;
                }
            }
        }
        if (!exp.expiryCode && exp.dateStr && exp.dateStr.length === 8) {
            const m = parseInt(exp.dateStr.slice(4, 6), 10);
            const d = exp.dateStr.slice(6, 8);
            const weeklyMonthChars = ['', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'O', 'N', 'D'];
            const monthNames = ['', 'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
            exp.expiryCode = (exp.expiryType === 'M') ? (monthNames[m] || '') : `${weeklyMonthChars[m]}${d}`;
        }
    }
    
    combined.sort((a,b) => a.dateObjValue - b.dateObjValue);
    
    const nowMs = Date.now();
    let liveTargetId = null;
    for (const exp of combined) {
        // An expiry is 'live' only if it is a placeholder/dummy that has NOT expired yet (upcoming or active today)
        if (exp.isDummy && exp.dateObjValue > nowMs) {
            liveTargetId = exp.id;
            break;
        }
    }
    
    for (const exp of combined) {
        exp.isLiveTarget = Boolean(liveTargetId && exp.id === liveTargetId);
    }
    
    // Update Title & Index button
    const titleEl = document.querySelector('.oc-title');
    const prettyName = window.ACTIVE_BASE_TICKER ? window.ACTIVE_BASE_TICKER.replace('NSE_', '').replace('BSE_', '').replace('_INDEX', '') : 'Options';
    if (titleEl) {
        titleEl.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="margin-right: -4px;"><path d="M15 18l-6-6 6-6"/></svg> ${prettyName} Options`;
    }
    
    const btnIndex = document.getElementById('btn_index');
    if (btnIndex && window.ACTIVE_BASE_TICKER) {
        const hasIndex = !window.ACTIVE_BASE_TICKER.startsWith('MCX_');
        if (hasIndex) {
            btnIndex.style.display = 'block';
            let idxSymbol = window.ACTIVE_BASE_TICKER.replace('NSE_', '').replace('BSE_', '').replace('MCX_', '').replace('_INDEX', '');
            if (!idxSymbol.endsWith('-INDEX')) idxSymbol += '-INDEX';
            btnIndex.onclick = () => {
                window.loadSymbol(idxSymbol);
                window.closeOptionsChainModal();
            };
        } else {
            btnIndex.style.display = 'none';
            btnIndex.onclick = null;
        }
    }

    let lastMonthLabel = null;
    let currentGroupDiv = null;
    let currentDaysRow = null;
    
    // Maintain chronological order but group by monthLabel
    combined.forEach(exp => {
        if (exp.monthLabel !== lastMonthLabel) {
            currentGroupDiv = document.createElement('div');
            currentGroupDiv.className = 'oc-month-group';
            
            const label = document.createElement('div');
            label.className = 'oc-month-label';
            label.innerText = exp.monthLabel;
            currentGroupDiv.appendChild(label);
            
            currentDaysRow = document.createElement('div');
            currentDaysRow.className = 'oc-days-row';
            currentGroupDiv.appendChild(currentDaysRow);
            
            strip.appendChild(currentGroupDiv);
            lastMonthLabel = exp.monthLabel;
        }
        
        const btn = document.createElement('button');
        let classes = ['oc-expiry'];
        if (exp.isGolden) {
            if (exp.isDummy) {
                classes.push('golden-missing');
            } else {
                classes.push('golden-ready');
            }
        } else if (exp.isDummy && !exp.isLiveTarget) {
            classes.push('disabled');
        }
        if (exp.isLiveTarget) {
            classes.push('live-target');
            if (!window.FyersAPI || !window.FyersAPI.token) classes.push('disabled');
        }
        
        if (currentExpiry && currentExpiry.id === exp.id) classes.push('active');
        
        btn.className = classes.join(' ');
        btn.innerText = exp.day;
        
        if (exp.isLiveTarget) {
            btn.title = (!window.FyersAPI || !window.FyersAPI.token) ? "Broker Disconnected. Login to Fyers to view Live Chain." : "Live Fyers Data";
        } else if (exp.isGolden && exp.isDummy) {
            btn.title = "Session ended. Download the latest data to view this expiry.";
        } else if (exp.isGolden && !exp.isDummy) {
            btn.title = "Latest data downloaded successfully!";
        }
        
        if (exp.isDummy && !exp.isLiveTarget) {
            btn.onclick = null;
        } else if (exp.isLiveTarget && (!window.FyersAPI || !window.FyersAPI.token)) {
            btn.onclick = null;
        } else {
            btn.onclick = () => selectExpiry(exp);
        }
        currentDaysRow.appendChild(btn);
    });
    
    if (window.checkGlobalGoldenPeriod) {
        window.checkGlobalGoldenPeriod();
    }

    setTimeout(() => {
        const activeBtn = baseStrip.querySelector('.oc-base-btn.active');
        if (activeBtn) {
            activeBtn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        }
        if (baseStrip._updateScrollButtons) baseStrip._updateScrollButtons();
        if (strip._updateScrollButtons) strip._updateScrollButtons();
    }, 50);
}

window.checkGlobalGoldenPeriod = function() {
    const sm = _getSyncManager();
    if (!sm) return;
    sm.getAllCsvExpiries().then(allCsvs => {
        let anyMissing = false;
        let anyReady = false;
        
        const now = Date.now();
        allCsvs.forEach(item => {
            const bt = item.baseTicker;
            const csvs = item.data;
            
            const downloadedDates = new Set(
                (window.HF_EXPIRIES || []).filter(e => e.baseTicker === bt).map(e => e.dateStr)
            );
            
            let hasMissing = false;
            let hasReady = false;
            
            for (const ce of csvs) {
                if (now >= ce.dateObjValue) {
                    if (now < (ce.dateObjValue + 86400000)) {
                        if (!downloadedDates.has(ce.dateStr)) {
                            hasMissing = true;
                            anyMissing = true;
                        } else {
                            hasReady = true;
                            anyReady = true;
                        }
                    }
                }
            }
            
            const baseBtn = document.getElementById(`oc-base-btn-${bt}`);
            if (baseBtn) {
                // Clear any existing dots
                const existing = baseBtn.querySelector('.status-dot-missing, .status-dot-ready');
                if (existing) existing.remove();
                
                if (hasMissing) {
                    baseBtn.innerHTML += ` <span class="status-dot-missing" title="Golden Period: Download Required"></span>`;
                } else if (hasReady) {
                    baseBtn.innerHTML += ` <span class="status-dot-ready" title="Golden Period: Data Downloaded"></span>`;
                }
            }
        });
        
        const iframe = document.querySelector('iframe[id^="tradingview_"]');
        if (iframe) {
            let doc = null;
            try { doc = iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document) || null; } catch (_) {}
            if (doc && doc.head) {
                const mainBtn = doc.getElementById('btn-option-chain-real');
                if (mainBtn) {
                    mainBtn.classList.remove('golden-pulse-missing', 'golden-pulse-ready');
                    if (anyMissing) {
                        mainBtn.classList.add('golden-pulse-missing');
                    } else if (anyReady) {
                        mainBtn.classList.add('golden-pulse-ready');
                    }
                }
                
                if (!doc.getElementById('golden-pulse-style')) {
                    const style = doc.createElement('style');
                    style.id = 'golden-pulse-style';
                    style.innerHTML = `
                        @keyframes actionPulseBadge {
                            0% { box-shadow: 0 0 0 0 rgba(255, 111, 0, 0.6); }
                            70% { box-shadow: 0 0 0 6px rgba(255, 111, 0, 0); }
                            100% { box-shadow: 0 0 0 0 rgba(255, 111, 0, 0); }
                        }
                        #btn-option-chain-real {
                            position: relative !important;
                        }
                        .golden-pulse-missing::after {
                            content: '';
                            position: absolute;
                            top: 4px;
                            right: 4px;
                            width: 7px;
                            height: 7px;
                            background-color: #ff6f00;
                            border-radius: 50%;
                            box-shadow: 0 0 0 1.5px var(--tv-color-platform-background, #fff);
                            animation: actionPulseBadge 2s infinite;
                            z-index: 2;
                        }
                        .golden-pulse-ready::after {
                            content: '';
                            position: absolute;
                            top: 4px;
                            right: 4px;
                            width: 7px;
                            height: 7px;
                            background-color: #4caf50;
                            border-radius: 50%;
                            box-shadow: 0 0 0 1.5px var(--tv-color-platform-background, #fff);
                            z-index: 2;
                        }
                    `;
                    doc.head.appendChild(style);
                }
            }
        }
    });
};

window.addEventListener('hf_csv_updated', () => {
    if (window.checkGlobalGoldenPeriod) window.checkGlobalGoldenPeriod();
});
setInterval(() => {
    if (window.checkGlobalGoldenPeriod) window.checkGlobalGoldenPeriod();
}, 60000);

async function selectExpiry(expiry) {
    currentExpiry = expiry;
    updateExpiryStrip();
    
    // In background, instantly check if this specific tab has newer data on HF. If so, it will sync and re-render.
    const sm = _getSyncManager();
    if (sm) {
        sm.forceSyncExpiry(expiry.id).then(updated => {
            if (updated && currentExpiry && currentExpiry.id === expiry.id) {
                // If it updated, fetch the freshest copy from DB and re-render
                sm.getExpiry(expiry.id).then(fresh => {
                    if (fresh) selectExpiry(fresh);
                });
            }
        });
    }
    
    window.ACTIVE_EXPIRY_FOLDER = expiry.folderPath;
    window.ACTIVE_EXPIRY_FILES = expiry.files; // Use cached files
    
    const tbody = document.getElementById('oc_table_body');
    const strikes = new Set();
    const symbols = {}; 
    let indexFile = null;
    let futFile = null;
    let futSymbol = null;

    const isMcx = expiry.baseTicker.startsWith('MCX_');
    const hasIndex = expiry.trackerData ? expiry.trackerData.index_available === true : !isMcx;

    // Ensure expiryCode and expiryType are attached
    if (!expiry.expiryCode || !expiry.expiryType) {
        const csvList = window.CSV_EXPIRIES_CACHE[expiry.baseTicker] || [];
        const ce = csvList.find(c => c.dateStr === expiry.dateStr);
        if (ce) {
            if (!expiry.expiryCode && ce.expiryCode) expiry.expiryCode = ce.expiryCode;
            if (!expiry.expiryType && ce.expiryType) expiry.expiryType = ce.expiryType;
        }
    }
    if (!expiry.expiryCode && expiry.dateStr && expiry.dateStr.length === 8) {
        const m = parseInt(expiry.dateStr.slice(4, 6), 10);
        const d = expiry.dateStr.slice(6, 8);
        const weeklyMonthChars = ['', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'O', 'N', 'D'];
        const monthNames = ['', 'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
        expiry.expiryCode = (expiry.expiryType === 'M') ? (monthNames[m] || '') : `${weeklyMonthChars[m]}${d}`;
    }

    if (expiry.trackerData && expiry.trackerData.lowest_strike && expiry.trackerData.highest_strike && expiry.trackerData.rounding_multiple) {
        // FAST PATH: Construct strikes mathematically from trackerData (0 Tree API calls!)
        const minL = expiry.trackerData.lowest_strike;
        const maxH = expiry.trackerData.highest_strike;
        const gap = expiry.trackerData.rounding_multiple;
        const sym = expiry.trackerData.symbol || 'NIFTY';
        const yy = expiry.dateStr ? expiry.dateStr.slice(2, 4) : '';
        const expCode = expiry.expiryCode || (expiry.dateStr ? expiry.dateStr.slice(4) : '');
        
        for (let s = minL; s <= maxH; s += gap) {
            strikes.add(s);
            symbols[`${s}_CE`] = `${sym}${yy}${expCode}${s}CE`;
            symbols[`${s}_PE`] = `${sym}${yy}${expCode}${s}PE`;
        }
        
        // Resolve futures contract
        if (expiry.files && expiry.files.length > 0) {
            const fFile = expiry.files.find(f => f.path.includes('FUT_'));
            if (fFile) {
                futSymbol = fFile.path.split('/').pop().split('_')[0];
            }
        }
        
        if (!futSymbol) {
            if (isMcx) {
                // In MCX commodities (e.g. Crude Oil), options expire in the month prior to their underlying futures
                const m = parseInt(expiry.dateStr.slice(4, 6), 10);
                const nextM = (m % 12) + 1;
                let yyNum = parseInt(yy, 10);
                if (m === 12) yyNum = (yyNum + 1) % 100;
                const yyStr = String(yyNum).padStart(2, '0');
                const monthNames = ['', 'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
                const nextMonthName = monthNames[nextM];
                futSymbol = `${sym}${yyStr}${nextMonthName}FUT`;
            } else {
                let monthlyCode = expiry.expiryType === 'M' ? expCode : null;
                if (!monthlyCode) {
                    const csvList = window.CSV_EXPIRIES_CACHE[expiry.baseTicker] || [];
                    const nextMonthly = csvList.find(c => c.expiryType === 'M' && c.dateObjValue >= expiry.dateObjValue);
                    if (nextMonthly && nextMonthly.expiryCode) {
                        monthlyCode = nextMonthly.expiryCode;
                    } else {
                        const m = parseInt(expiry.dateStr.slice(4, 6), 10);
                        const monthNames = ['', 'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
                        monthlyCode = monthNames[m] || 'OCT';
                    }
                }
                futSymbol = `${sym}${yy}${monthlyCode}FUT`;
            }
        }
        
        let endDateStr = expiry.trackerData.end_date || (expiry.dateStr ? `${expiry.dateStr.slice(0,4)}-${expiry.dateStr.slice(4,6)}-${expiry.dateStr.slice(6,8)}` : '');
        let startDateStr = expiry.trackerData.start_date;
        if (!startDateStr && endDateStr) {
            const parts = endDateStr.split('-').map(Number);
            const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
            d.setUTCDate(d.getUTCDate() - 100);
            startDateStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
        }
        
        const dailySuffix = (expiry.trackerData.timeframes && String(expiry.trackerData.timeframes).split('|').map(t => t.trim()).includes('1D')) ? '1D' : 'D';

        if (hasIndex) {
            const idxTicker = expiry.trackerData.ticker || `${sym}50-INDEX`;
            indexFile = {
                path: `${expiry.baseTicker}/option_data/parquet/${expiry.folderPath}/${idxTicker}_${dailySuffix}_${startDateStr}_to_${endDateStr}.parquet`
            };
        }
        
        if (futSymbol) {
            futFile = {
                path: `${expiry.baseTicker}/option_data/parquet/${expiry.folderPath}/${futSymbol}_${dailySuffix}_${startDateStr}_to_${endDateStr}.parquet`
            };
        }
    } else if (!expiry.isLiveTarget) {
        // Fallback: If tracker.csv metadata is missing, query the files from HF Tree API
        if (!expiry.files || expiry.files.length === 0) {
            const sm = await _waitForSyncManager();
            if (sm) await sm.ensureFilesLoaded(expiry);
        }
        
        if (!expiry.files || expiry.files.length === 0) {
            tbody.innerHTML = '<div style="padding: 40px; text-align: center; color: red;">No files found</div>';
            return;
        }
        
        for (let f of (expiry.files || [])) {
            const filename = f.path.split('/').pop();
            
            if (hasIndex && (filename.includes('-INDEX_D_') || filename.includes('-INDEX_1_'))) {
                if (!indexFile || filename.includes('_D_')) {
                    indexFile = f;
                }
            }
            if (filename.includes('FUT_')) {
                futSymbol = filename.split('_')[0];
                if (!futFile || filename.includes('_D_')) {
                    futFile = f;
                }
            }
            
            const match = filename.match(/[A-Z]+.+?(\d{3,6})([CP]E)_/);
            if (match) {
                const strike = parseInt(match[1], 10);
                const type = match[2];
                strikes.add(strike);
                const symbol = filename.split('_')[0]; 
                symbols[`${strike}_${type}`] = symbol;
            }
        }
    } else if (expiry.isLiveTarget) {
        // Fabricate LIVE rows for un-downloaded live target
        const validExpiries = (window.HF_EXPIRIES || []).filter(e => e.baseTicker === expiry.baseTicker && !e.isDummy);
        const lastValid = validExpiries[validExpiries.length - 1];
        if (!lastValid) {
            tbody.innerHTML = '<div style="padding: 40px; text-align: center; color: red;">Cannot generate live chain: No historical reference data found.</div>';
            return;
        }
        
        let gap = 50;
        const base = expiry.baseTicker.replace('NSE_', '').replace('BSE_', '').replace('_INDEX', '').replace('MCX_', '');
        if (base.includes('BANKNIFTY') || base.includes('NIFTYBANK') || base.includes('SENSEX') || base.includes('BANKEX')) {
            gap = 100;
        } else if (base.includes('MIDCPNIFTY')) {
            gap = 25;
        }
        
        if (lastValid.trackerData && lastValid.trackerData.rounding_multiple) {
            gap = lastValid.trackerData.rounding_multiple;
        } else if (lastValid.files && lastValid.files.length > 0) {
            let lastStrikes = [];
            for (let f of lastValid.files) {
                const match = f.path.split('/').pop().match(/[A-Z]+.+?(\d{3,6})([CP]E)_/);
                if (match) lastStrikes.push(parseInt(match[1], 10));
            }
            lastStrikes = [...new Set(lastStrikes)].sort((a,b) => a-b);
            if (lastStrikes.length >= 2) gap = lastStrikes[1] - lastStrikes[0];
        }
        
        const isMcxLive = expiry.baseTicker.startsWith('MCX_');
        const exchange = isMcxLive ? 'MCX' : (expiry.baseTicker.startsWith('BSE') ? 'BSE' : 'NSE');
        const yy = expiry.dateStr.slice(2,4); 
        const expCode = expiry.expiryCode || (expiry.dateStr ? expiry.dateStr.slice(4) : '');
        
        tbody.innerHTML = '<div style="padding: 40px; text-align: center;">Calculating limits from 6-month history...</div>';
        
        (async () => {
            let refStrike = 24000;
            if (lastValid.trackerData && lastValid.trackerData.lowest_strike && lastValid.trackerData.highest_strike) {
                refStrike = Math.round(((Number(lastValid.trackerData.lowest_strike) + Number(lastValid.trackerData.highest_strike)) / 2) / gap) * gap;
            }
            let minL = refStrike - (gap * 30);
            let maxH = refStrike + (gap * 30);
            let mcxFutSym = null;
            
            try {
                if (!window.db && typeof window._tvStartDuckDB === 'function') window._tvStartDuckDB();
                while(!window.db) { await new Promise(r => setTimeout(r, 100)); }
                
                let refDPath = null;
                if (lastValid.trackerData) {
                    let endD = lastValid.trackerData.end_date || (lastValid.dateStr ? `${lastValid.dateStr.slice(0,4)}-${lastValid.dateStr.slice(4,6)}-${lastValid.dateStr.slice(6,8)}` : '');
                    let startD = lastValid.trackerData.start_date;
                    if (!startD && endD) {
                        const parts = endD.split('-').map(Number);
                        const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
                        d.setUTCDate(d.getUTCDate() - 100);
                        startD = `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
                    }
                    const dailySfx = (lastValid.trackerData.timeframes && String(lastValid.trackerData.timeframes).split('|').map(t => t.trim()).includes('1D')) ? '1D' : 'D';
                    if (isMcxLive) {
                        const m = parseInt(lastValid.dateStr.slice(4, 6), 10);
                        const nextM = (m % 12) + 1;
                        let yyNum = parseInt(lastValid.dateStr.slice(2, 4), 10);
                        if (m === 12) yyNum = (yyNum + 1) % 100;
                        const yyStr = String(yyNum).padStart(2, '0');
                        const monthNames = ['', 'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
                        mcxFutSym = `${base}${yyStr}${monthNames[nextM]}FUT`;
                        refDPath = `${lastValid.baseTicker}/option_data/parquet/${lastValid.folderPath}/${mcxFutSym}_${dailySfx}_${startD}_to_${endD}.parquet`;
                    } else {
                        const idxTicker = lastValid.trackerData.ticker || `${lastValid.trackerData.symbol || 'NIFTY'}50-INDEX`;
                        refDPath = `${lastValid.baseTicker}/option_data/parquet/${lastValid.folderPath}/${idxTicker}_${dailySfx}_${startD}_to_${endD}.parquet`;
                    }
                } else {
                    if (!lastValid.files || lastValid.files.length === 0) {
                        const sm = await _waitForSyncManager();
                        if (sm) await sm.ensureFilesLoaded(lastValid);
                    }
                    let refD = (lastValid.files || []).find(f => isMcxLive ? f.path.includes('FUT_') : (f.path.includes('-INDEX_D_') || f.path.includes('-INDEX_1_')));
                    if (refD) refDPath = refD.path;
                }
                
                if (refDPath) {
                    const indexUrl = `https://huggingface.co/datasets/deep776/FYERS_${expiry.baseTicker}/resolve/main/${refDPath}`;
                    const vfsName = await window.ensureParquetLoaded(indexUrl);
                    const conn = await window.db.connect();
                    const metaRes = await conn.query(`SELECT MAX(time) as t FROM read_parquet('${vfsName}')`);
                    const maxT = Number(metaRes.toArray()[0].t) || Math.floor(Date.now() / 1000);
                    const sixMonthsAgo = maxT - (180 * 24 * 60 * 60);
                    const result = await conn.query(`SELECT MIN(low) as minL, MAX(high) as maxH FROM read_parquet('${vfsName}') WHERE time >= ${sixMonthsAgo}`);
                    const rows = result.toArray();
                    if (rows.length > 0 && rows[0].minL != null && rows[0].maxH != null) {
                        minL = Math.floor(Number(rows[0].minL) / gap) * gap;
                        maxH = Math.ceil(Number(rows[0].maxH) / gap) * gap;
                        minL = Math.floor((minL * 0.95) / gap) * gap;
                        maxH = Math.ceil((maxH * 1.05) / gap) * gap;
                    }
                    await conn.close();
                }
            } catch(e) {
                console.error("Failed 6-month limit check, fallback to static gap math", e);
            }
            
            for (let s = minL; s <= maxH; s += gap) {
                strikes.add(s);
                const strikeStr = s.toString();
                symbols[`${s}_CE`] = `${exchange}:${base}${yy}${expCode}${strikeStr}CE|LIVE`;
                symbols[`${s}_PE`] = `${exchange}:${base}${yy}${expCode}${strikeStr}PE|LIVE`;
            }
            
            const sortedStrikes = Array.from(strikes).sort((a,b) => a - b);
            renderTable(sortedStrikes, symbols, expiry.atmPrice != null ? Number(expiry.atmPrice) : null);
            
            if (window.FyersAPI) {
                try {
                    const symbol = isMcxLive ? `${exchange}:${mcxFutSym || `${base}${yy}${expCode}FUT`}` : `${exchange}:${base}-INDEX`;
                    const today = new Date();
                    today.setHours(0,0,0,0);
                    const bars = await window.FyersAPI.getHistory(symbol, '1', today.getTime()/1000, Date.now()/1000);
                    if (bars && bars.length > 0) {
                        const newAtmPrice = Number(bars[bars.length - 1].close);
                        expiry.atmPrice = newAtmPrice;
                        if (currentExpiry && currentExpiry.dateStr === expiry.dateStr) {
                            renderTable(sortedStrikes, symbols, newAtmPrice);
                        }
                    }
                } catch (e) { console.error("Live ATM fetch failed", e); }
            }
        })();
        return;
    }
    
    const sortedStrikes = Array.from(strikes).sort((a,b) => a - b);
    
    const btnIndex = document.getElementById('btn_index');
    if (btnIndex) {
        btnIndex.style.display = hasIndex ? 'block' : 'none';
        if (hasIndex) {
            let idxSymbol = expiry.baseTicker.replace('NSE_', '').replace('BSE_', '').replace('MCX_', '').replace('_INDEX', '');
            if (!idxSymbol.endsWith('-INDEX')) idxSymbol += '-INDEX';
            btnIndex.onclick = () => {
                window.loadSymbol(idxSymbol);
                window.closeOptionsChainModal();
            };
        } else {
            btnIndex.onclick = null;
        }
    }
    
    const btnFutures = document.getElementById('btn_futures');
    if (futSymbol) {
        btnFutures.style.display = 'block';
        btnFutures.onclick = () => {
            window.loadSymbol(futSymbol);
            window.closeOptionsChainModal();
        };
    } else {
        btnFutures.style.display = 'none';
    }
    
    // 1. Instant render from cache (with cached ATM price if available)
    const cachedAtm = (expiry.atmPrice != null && Number.isFinite(Number(expiry.atmPrice))) ? Number(expiry.atmPrice) : null;
    renderTable(sortedStrikes, symbols, cachedAtm);
    
    // 2. Background ATM price fetch
    // We fetch if we don't have a cached price, or if it's the absolute nearest expiry (which could still be actively trading)
    const validExps = expiries.filter(e => e.baseTicker === expiry.baseTicker && !e.isDummy);
    const isNearest = validExps.length > 0 && validExps[validExps.length - 1].dateStr === expiry.dateStr;
    
    const refFile = indexFile || futFile;
    if (refFile && (cachedAtm == null || isNearest)) {
        (async () => {
            try {
                if (!window.db && typeof window._tvStartDuckDB === 'function') window._tvStartDuckDB();
                while(!window.db) { await new Promise(r => setTimeout(r, 100)); }
                const refUrl = `https://huggingface.co/datasets/deep776/FYERS_${expiry.baseTicker}/resolve/main/${refFile.path}`;
                const vfsName = await window.ensureParquetLoaded(refUrl);
                const conn = await window.db.connect();
                const result = await conn.query(`SELECT close FROM read_parquet('${vfsName}') ORDER BY time DESC LIMIT 1`);
                const rows = result.toArray();
                if (rows.length > 0 && rows[0].close != null) {
                    const newAtmPrice = Number(rows[0].close);
                    
                    // Cache it permanently to IndexedDB as a plain JS Number (never BigInt!)
                    if (Number.isFinite(newAtmPrice) && expiry.atmPrice !== newAtmPrice) {
                        expiry.atmPrice = newAtmPrice;
                        const sm = _getSyncManager();
                        if (sm) {
                            try { await sm.saveExpiry(expiry); } catch (e) { console.warn("Failed to save ATM price to cache", e); }
                        }
                        
                        // Re-render with updated ATM highlighting if they are still viewing this tab
                        if (currentExpiry && currentExpiry.dateStr === expiry.dateStr) {
                            renderTable(sortedStrikes, symbols, newAtmPrice);
                        }
                    }
                }
                await conn.close();
            } catch(e) { console.error("ATM fetch failed", e); }
        })();
    } else if (expiry.isLiveTarget) {
        (async () => {
            try {
                let newAtmPrice = null;
                if (window.FyersAPI) {
                    const base = expiry.baseTicker.replace('NSE_', '').replace('BSE_', '').replace('_INDEX', '').replace('MCX_', '');
                    const exchange = expiry.baseTicker.startsWith('MCX') ? 'MCX' : (expiry.baseTicker.startsWith('BSE') ? 'BSE' : 'NSE');
                    const symbol = expiry.baseTicker.startsWith('MCX') ? `${exchange}:${futSymbol || `${base}-INDEX`}` : `${exchange}:${base}-INDEX`;
                    const today = new Date();
                    today.setHours(0,0,0,0);
                    const bars = await window.FyersAPI.getHistory(symbol, '1', today.getTime()/1000, Date.now()/1000);
                    if (bars && bars.length > 0) {
                        newAtmPrice = Number(bars[bars.length - 1].close);
                    }
                }
                
                // Fallback to last valid parquet if live data failed (offline/disconnected)
                if (!newAtmPrice) {
                    const validList = (window.HF_EXPIRIES || []).filter(e => e.baseTicker === expiry.baseTicker && !e.isDummy);
                    const lastValid = validList[validList.length - 1];
                    if (lastValid && lastValid.files) {
                        let idxF = lastValid.files.find(f => f.path.includes('-INDEX_D_') || f.path.includes('-INDEX_1_') || f.path.includes('FUT_'));
                        if (idxF) {
                            if (!window.db && typeof window._tvStartDuckDB === 'function') window._tvStartDuckDB();
                            while(!window.db) { await new Promise(r => setTimeout(r, 100)); }
                            const indexUrl = `https://huggingface.co/datasets/deep776/FYERS_${expiry.baseTicker}/resolve/main/${idxF.path}`;
                            const vfsName = await window.ensureParquetLoaded(indexUrl);
                            const conn = await window.db.connect();
                            const result = await conn.query(`SELECT close FROM read_parquet('${vfsName}') ORDER BY time DESC LIMIT 1`);
                            const rows = result.toArray();
                            if (rows.length > 0 && rows[0].close != null) {
                                newAtmPrice = Number(rows[0].close);
                            }
                            await conn.close();
                        }
                    }
                }

                if (newAtmPrice && Number.isFinite(newAtmPrice) && expiry.atmPrice !== newAtmPrice) {
                    expiry.atmPrice = newAtmPrice;
                    if (currentExpiry && currentExpiry.dateStr === expiry.dateStr) {
                        renderTable(sortedStrikes, symbols, newAtmPrice);
                    }
                }
            } catch (e) { console.error("Live ATM fetch failed", e); }
        })();
    }
}

function renderTable(strikes, symbols, atmPrice) {
    const tbody = document.getElementById('oc_table_body');
    tbody.innerHTML = '';

    const numericAtm = (atmPrice != null && atmPrice !== '' && Number.isFinite(Number(atmPrice))) ? Number(atmPrice) : null;
    
    let currentSymbol = null;
    try { currentSymbol = window.tvWidget.activeChart().symbol(); } catch(e) {}
    
    let atmIndex = -1;
    let minDiff = Infinity;
    
    if (numericAtm !== null) {
        strikes.forEach((strike, i) => {
            const diff = Math.abs(Number(strike) - numericAtm);
            if (diff < minDiff) {
                minDiff = diff;
                if (numericAtm > Number(strike)) {
                    atmIndex = i + 1;
                } else {
                    atmIndex = i;
                }
            }
        });
    }
    
    strikes.forEach((strike, i) => {
        if (i === atmIndex && numericAtm !== null) {
            const atmRow = document.createElement('div');
            atmRow.className = 'atm-row';
            atmRow.id = 'atm-marker-row';
            atmRow.innerHTML = `
                <div class="atm-line"></div>
                <div class="atm-marker">${(window.ACTIVE_BASE_TICKER || '').replace('NSE_', '').replace('BSE_', '').replace('_INDEX', '').replace('MCX_', '')} ${numericAtm.toFixed(2)}</div>
            `;
            tbody.appendChild(atmRow);
        }
        
        const ceSymbol = symbols[`${strike}_CE`];
        const peSymbol = symbols[`${strike}_PE`];
        
        const isCeActive = ceSymbol === currentSymbol;
        const isPeActive = peSymbol === currentSymbol;
        
        let callItm = false;
        let putItm = false;
        if (numericAtm !== null) {
            if (Number(strike) < numericAtm) callItm = true;
            if (Number(strike) > numericAtm) putItm = true;
        }
        
        const row = document.createElement('div');
        row.className = `oc-row`;
        
        row.innerHTML = `
            <div class="oc-cell call-cell ${isCeActive ? 'active' : ''} ${callItm ? 'itm' : ''}" onclick="window.loadSymbol('${ceSymbol || ''}')">
                ${ceSymbol ? 'Call '+strike.toLocaleString() : '-'}
            </div>
            <div class="oc-cell strike-cell">${strike.toLocaleString()}</div>
            <div class="oc-cell put-cell ${isPeActive ? 'active' : ''} ${putItm ? 'itm' : ''}" onclick="window.loadSymbol('${peSymbol || ''}')">
                ${peSymbol ? 'Put '+strike.toLocaleString() : '-'}
            </div>
        `;
        tbody.appendChild(row);
    });
    
    if (numericAtm !== null && atmIndex >= strikes.length) {
        const atmRow = document.createElement('div');
        atmRow.className = 'atm-row';
        atmRow.id = 'atm-marker-row';
        atmRow.innerHTML = `
            <div class="atm-line"></div>
            <div class="atm-marker">${(window.ACTIVE_BASE_TICKER || '').replace('NSE_', '').replace('BSE_', '').replace('_INDEX', '').replace('MCX_', '')} ${numericAtm.toFixed(2)}</div>
        `;
        tbody.appendChild(atmRow);
    }
    
    if (numericAtm !== null && atmIndex >= 0) {
        setTimeout(() => {
            const el = document.getElementById(`atm-marker-row`);
            if (el) {
                el.scrollIntoView({ behavior: 'auto', block: 'center' });
            }
        }, 50);
    }
}

window.loadSymbol = function(symbol) {
    if (!symbol || symbol === 'undefined') return;
    if (window.tvWidget) {
        window.tvWidget.setSymbol(symbol, window.tvWidget.symbolInterval().interval, () => {});
        window.closeOptionsChainModal();
    }
};

const _initOptionsChainModal = () => {
    buildModal();
    fetchExpiries();
};
if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', _initOptionsChainModal);
} else {
    _initOptionsChainModal();
}

window.addEventListener('hf_expiry_updated', (e) => {
    // If the modal is currently open, auto-refresh the list when background sync completes a folder
    if (modalOverlay && modalOverlay.style.display !== 'none') {
        fetchExpiries();
    }
});
