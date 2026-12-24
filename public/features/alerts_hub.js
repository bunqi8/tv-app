/**
 * Phase 1 Trading Hub Alerts & Telegram Setup Module (Lazy-Loaded Post-Chart-Ready)
 *
 * Responsibilities:
 *  - Receives live backend WebSocket `alert_event` notifications -> displays in TVNotify with matching severity/priority
 *  - Hybrid Relay (`sendAlert`): forwards frontend-only events (Fyers expiry/failures, Exit All summary, Test) to `/api/alerts/notify`
 *  - Runtime E2E-encrypted Configuration UI (`openModal`): Telegram Bot Token, Chat IDs, Forum Topics, Urgent Call/Webhook, API Caller snippet
 */
(function (window) {
    'use strict';

    if (window.TVAlertsHub) return;

    const SEV_TO_NOTIFY = {
        CRITICAL: { type: 'error', priority: 'critical', icon: '🚨' },
        HIGH: { type: 'warning', priority: 'high', icon: '⚠️' },
        NORMAL: { type: 'success', priority: 'normal', icon: '✓' },
        LOW: { type: 'info', priority: 'low', icon: 'i' }
    };

    class TradingAlertsHub {
        constructor() {
            this.selectedEndpointId = null;
            this._lastFyersConnected = null;
            this._toolbarBtnId = 'btn-alerts-hub-toolbar';
            this._toolbarWrapId = 'header-toolbar-alerts-hub';
            this.bindListeners();
            this.startHeaderButtonSync();
        }

        startHeaderButtonSync() {
            if (typeof document === 'undefined') return;
            this.injectHeaderButton();
            if (!this._headerSyncTimer) {
                this._headerSyncTimer = setInterval(() => this.injectHeaderButton(), 1500);
            }
        }

        injectHeaderButton() {
            try {
                const iframe = document.querySelector('#tv_chart_container iframe')
                    || document.querySelector('iframe[id^="tradingview_"]')
                    || document.querySelector('iframe');
                const iframeDoc = iframe && (iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document));
                if (!iframeDoc || !iframeDoc.head || !iframeDoc.body) return;

                if (!iframeDoc.getElementById('tv-alerts-toolbar-css')) {
                    const st = iframeDoc.createElement('style');
                    st.id = 'tv-alerts-toolbar-css';
                    st.textContent = `
                        #${this._toolbarWrapId} { display: inline-flex; align-items: center; height: 100%; }
                        #${this._toolbarBtnId} .tv-alerts-btn-text { display: inline-block; }
                        @media (max-width: 767px) {
                            #${this._toolbarBtnId}.withText-ptpAHg8E { padding-right: 5px !important; padding-left: 5px !important; }
                            #${this._toolbarBtnId} .tv-alerts-btn-text { display: none !important; }
                        }
                    `;
                    iframeDoc.head.appendChild(st);
                }

                if (iframeDoc.getElementById(this._toolbarBtnId)) return;

                const indWrap = iframeDoc.getElementById('header-toolbar-indicators');
                const anchor = (indWrap && (indWrap.closest('.group-MBOVGQRI') || indWrap))
                    || iframeDoc.querySelector('.group-MBOVGQRI')
                    || iframeDoc.querySelector('.group-wWM3zP_M');
                if (!anchor || !anchor.parentNode) return;

                const svgIcon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none"><path fill="currentColor" d="M19.215 15.2a.304.304 0 0 1 .57 0l.6 1.617c.308.833.965 1.49 1.798 1.798l1.618.6a.304.304 0 0 1 0 .57l-1.618.6-.155.061c-.76.33-1.354.956-1.643 1.737l-.51 1.373-.09.245a.304.304 0 0 1-.549.047l-.021-.047-.091-.245-.509-1.373a3.04 3.04 0 0 0-1.643-1.737l-.155-.061-1.618-.6a.304.304 0 0 1 0-.57l1.618-.6a3.04 3.04 0 0 0 1.798-1.798zM14.463 5.011A9 9 0 0 1 23 14h-1a8 8 0 1 0-8 8v1l-.463-.012A9 9 0 0 1 14 5zM19.5 17.298a4.04 4.04 0 0 1-2.202 2.202 4.04 4.04 0 0 1 2.202 2.201 4.04 4.04 0 0 1 2.201-2.201 4.04 4.04 0 0 1-2.201-2.202M15 15.002h-4v-1h3v-5h1zM8.643 3.68 3.734 8.997l-.367-.339L3 8.32l4.91-5.317zm16.355 4.64-.368.338-.367.34L19.36 3.68l.735-.678z"></path></svg>';
                const html = `
                    <div class="separatorWrap-MBOVGQRI" id="${this._toolbarWrapId}-sep"><div class="separator-xVhBjD5m separator-MBOVGQRI"></div></div>
                    <div class="group-MBOVGQRI" id="${this._toolbarWrapId}">
                        <div class="wrap-n5bmFxyX">
                            <button aria-label="Alert Hub (Telegram &amp; Urgent Calls)" data-role="button" data-tooltip="Alert Hub (Telegram &amp; Urgent Calls)" tabindex="-1" type="button"
                                class="button-OhqNVIYA button-ptpAHg8E withText-ptpAHg8E button-GwQQdU8S apply-common-tooltip isInteractive-GwQQdU8S accessible-GwQQdU8S"
                                id="${this._toolbarBtnId}">
                                <span role="img" class="icon-GwQQdU8S" aria-hidden="true">${svgIcon}</span>
                                <div class="js-button-text text-GwQQdU8S tv-alerts-btn-text">Alert</div>
                            </button>
                        </div>
                    </div>
                `;
                anchor.insertAdjacentHTML('afterend', html);
                const btn = iframeDoc.getElementById(this._toolbarBtnId);
                if (btn) {
                    btn.addEventListener('click', (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        this.openModal();
                    });
                }
            } catch (_) {}
        }

        getAvailableEndpoints() {
            const api = window.MT5API;
            if (!api || !Array.isArray(api.endpoints)) return [];
            return api.endpoints.filter((e) => e && e.url && e.enabled !== false);
        }

        resolveEndpoint(preferredId = null) {
            const api = window.MT5API;
            const list = this.getAvailableEndpoints();
            const pickId = preferredId || this.selectedEndpointId;
            if (pickId) {
                const hit = list.find((e) => e.id === pickId);
                if (hit) return hit;
            }
            if (api && typeof api.getActiveEndpoint === 'function') {
                const act = api.getActiveEndpoint();
                if (act) return act;
            }
            return list.find((e) => e.status === 'online') || list[0] || null;
        }

        _buildHeaders(ep, manualApiKey = '') {
            const api = window.MT5API;
            if (manualApiKey && (!ep || manualApiKey !== (ep.apiKey || ''))) {
                return {
                    'Content-Type': 'application/json',
                    'X-Bridge-Key': manualApiKey.trim()
                };
            }
            if (ep && api && typeof api.getReqHeaders === 'function') {
                return { 'Content-Type': 'application/json', ...api.getReqHeaders(ep) };
            }
            return { 'Content-Type': 'application/json' };
        }

        async sendAlert({ category = 'frontend', severity = 'NORMAL', title = 'Notification', message = '', topicKey = '', dedupKey = null, dedupWindowSec = 0, payload = null } = {}) {
            const ep = this.resolveEndpoint();
            if (!ep || !ep.url) return { success: false, error: 'No bridge endpoint connected' };
            try {
                const res = await fetch(`${ep.url.replace(/\/+$/, '')}/api/alerts/notify`, {
                    method: 'POST',
                    headers: this._buildHeaders(ep),
                    body: JSON.stringify({
                        category,
                        severity: String(severity || 'NORMAL').toUpperCase(),
                        title,
                        message,
                        topic_key: topicKey || category,
                        dedup_key: dedupKey,
                        dedup_window_sec: Number(dedupWindowSec || 0),
                        payload: payload || null
                    }),
                    signal: AbortSignal.timeout(5000)
                });
                return await res.json();
            } catch (e) {
                return { success: false, error: e.message || String(e) };
            }
        }

        bindListeners() {
            if (typeof window.TVLazyLoadFeature === 'function' && !window.TVNotifyGuard) {
                window.TVLazyLoadFeature('features/notify_guard.js?v=20261219ng1', { immediate: true }).catch(() => {});
            }
            window.addEventListener('mt5_alert_event', (e) => {
                const ev = e && e.detail;
                if (!ev || !window.TVNotify || typeof window.TVNotify.show !== 'function') return;
                if (ev.title === 'Exit All Completed' && window.TradeUIInstance && (Date.now() - Number(window.TradeUIInstance._lastExitAllReceiptAt || 0)) < 15000) {
                    return;
                }
                const sev = String(ev.severity || 'NORMAL').toUpperCase();
                const cfg = SEV_TO_NOTIFY[sev] || SEV_TO_NOTIFY.NORMAL;
                const txt = ev.title ? `${ev.title}: ${ev.message || ''}` : (ev.message || '');
                const isConnEv = /reconnected|disconnected|back online/i.test(txt);
                window.TVNotify.show({
                    id: isConnEv ? 'mt5-chart-conn' : undefined,
                    replaceMessage: isConnEv ? true : undefined,
                    type: cfg.type,
                    priority: cfg.priority,
                    icon: cfg.icon,
                    message: txt,
                    execKind: ev.title === 'Exit All Completed' ? 'closed' : undefined,
                    groupKey: (!isConnEv && ev.category) ? `hub_${ev.category}` : undefined
                });
            });

            window.addEventListener('fyers_connection_status', (e) => {
                const d = (e && e.detail) || {};
                const isConn = Boolean(d.connected);
                if (this._lastFyersConnected === true && !isConn) {
                    this.sendAlert({
                        category: 'fyers',
                        severity: 'HIGH',
                        title: 'Fyers Session Offline',
                        message: 'Fyers token expired or disconnected — refresh session to keep Indian market alerts active.',
                        topicKey: 'fyers',
                        dedupKey: 'fyers_offline_relay',
                        dedupWindowSec: 120
                    });
                }
                this._lastFyersConnected = isConn;
            });

            window.addEventListener('fyers_token_refreshed', (e) => {
                const d = (e && e.detail) || {};
                const acc = d.account || {};
                this.sendAlert({
                    category: 'fyers',
                    severity: 'LOW',
                    title: 'Fyers Token Refreshed',
                    message: `Session refreshed for ${acc.displayName || acc.fyId || acc.fy_id || 'Fyers account'}.`,
                    topicKey: 'fyers',
                    dedupKey: `fyers_token_ok_${acc.id || acc.fyId || acc.fy_id || 'default'}`,
                    dedupWindowSec: 60
                });
            });
        }

        _getTheme() {
            const ui = window.TradeUIInstance;
            if (ui && typeof ui.getTheme === 'function') return ui.getTheme();
            return { isDark: false, panelBg: '#ffffff', cardBg: '#f8fafc', border: '#e2e8f0', text: '#131722', textMuted: '#64748b' };
        }

        _esc(s) {
            return String(s == null ? '' : s)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;');
        }

        async _fetchConfigAndRecent(ep, manualKey) {
            const base = ep.url.replace(/\/+$/, '');
            const headers = this._buildHeaders(ep, manualKey);
            const [cfgRes, recRes] = await Promise.allSettled([
                fetch(`${base}/api/alerts/config`, { headers, signal: AbortSignal.timeout(5000) }).then((r) => r.json()),
                fetch(`${base}/api/alerts/recent?limit=12`, { headers, signal: AbortSignal.timeout(5000) }).then((r) => r.json())
            ]);
            return {
                cfg: cfgRes.status === 'fulfilled' ? cfgRes.value : null,
                recent: recRes.status === 'fulfilled' ? recRes.value : null
            };
        }

        async openModal() {
            if (typeof document === 'undefined' || !document.body) return;
            let modal = document.getElementById('tv-alerts-hub-modal');
            if (!modal) {
                modal = document.createElement('div');
                modal.id = 'tv-alerts-hub-modal';
                modal.onclick = (e) => { if (e.target === modal) modal.style.display = 'none'; };
                document.body.appendChild(modal);
            }

            const t = this._getTheme();
            const bg = t.isDark ? '#131722' : '#ffffff';
            const subBg = t.isDark ? '#1b202e' : '#f8fafc';
            const border = t.isDark ? '#2a2e39' : '#e2e8f0';
            const fg = t.text || (t.isDark ? '#e5e7eb' : '#131722');
            const muted = t.textMuted || (t.isDark ? '#8b93a7' : '#64748b');
            const inpBg = t.isDark ? '#111520' : '#ffffff';

            modal.style.cssText = 'position:fixed;inset:0;z-index:100065;background:rgba(15,23,42,0.58);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;padding:16px;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif;';

            const eps = this.getAvailableEndpoints();
            const ep = this.resolveEndpoint();
            const epOptions = eps.map((e) => `<option value="${this._esc(e.id)}" ${ep && ep.id === e.id ? 'selected' : ''}>${this._esc(e.name || e.url)} (${this._esc(e.status || 'unknown')})</option>`).join('');

            modal.innerHTML = `
                <div id="tv-alerts-hub-card" style="width:650px;max-width:100%;max-height:92vh;display:flex;flex-direction:column;background:${bg};color:${fg};border:1px solid ${border};border-radius:12px;box-shadow:0 24px 60px rgba(0,0,0,0.45);overflow:hidden;">
                    <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid ${border};background:${subBg};">
                        <div style="display:flex;align-items:center;gap:8px;">
                            <span style="display:inline-flex;align-items:center;"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="20" height="20" fill="none"><path fill="currentColor" d="M19.215 15.2a.304.304 0 0 1 .57 0l.6 1.617c.308.833.965 1.49 1.798 1.798l1.618.6a.304.304 0 0 1 0 .57l-1.618.6-.155.061c-.76.33-1.354.956-1.643 1.737l-.51 1.373-.09.245a.304.304 0 0 1-.549.047l-.021-.047-.091-.245-.509-1.373a3.04 3.04 0 0 0-1.643-1.737l-.155-.061-1.618-.6a.304.304 0 0 1 0-.57l1.618-.6a3.04 3.04 0 0 0 1.798-1.798zM14.463 5.011A9 9 0 0 1 23 14h-1a8 8 0 1 0-8 8v1l-.463-.012A9 9 0 0 1 14 5zM19.5 17.298a4.04 4.04 0 0 1-2.202 2.202 4.04 4.04 0 0 1 2.202 2.201 4.04 4.04 0 0 1 2.201-2.201 4.04 4.04 0 0 1-2.201-2.202M15 15.002h-4v-1h3v-5h1zM8.643 3.68 3.734 8.997l-.367-.339L3 8.32l4.91-5.317zm16.355 4.64-.368.338-.367.34L19.36 3.68l.735-.678z"></path></svg></span>
                            <span style="font-size:14px;font-weight:800;">Telegram User API, Bot &amp; Urgent Call Hub</span>
                            <span id="tv-ah-status-pill" style="padding:2px 8px;border-radius:999px;font-size:10.5px;font-weight:700;background:rgba(41,98,255,0.14);color:#2962ff;">Loading…</span>
                        </div>
                        <button id="tv-ah-close" type="button" style="background:none;border:none;color:${muted};font-size:16px;cursor:pointer;padding:2px 6px;">✕</button>
                    </div>
                    <div style="padding:14px 16px;overflow-y:auto;display:flex;flex-direction:column;gap:12px;font-size:12px;">
                        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:10px;border:1px solid ${border};border-radius:8px;background:${subBg};">
                            <div>
                                <div style="font-size:10.5px;font-weight:700;color:${muted};margin-bottom:4px;">Bridge Gateway Endpoint</div>
                                ${eps.length ? `<select id="tv-ah-ep" style="width:100%;height:30px;padding:0 8px;border-radius:6px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:11.5px;">${epOptions}</select>`
                                    : `<input id="tv-ah-custom-url" placeholder="https://your-domain.com:8000" style="width:100%;height:30px;padding:0 8px;border-radius:6px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:11.5px;box-sizing:border-box;">`}
                            </div>
                            <div>
                                <div style="font-size:10.5px;font-weight:700;color:${muted};margin-bottom:4px;">API Key Override (uses bridge key if blank)</div>
                                <input id="tv-ah-apikey" type="password" placeholder="${ep && ep.apiKey ? 'Using configured endpoint key' : 'Enter X-Bridge-Key'}" style="width:100%;height:30px;padding:0 8px;border-radius:6px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:11.5px;box-sizing:border-box;">
                            </div>
                        </div>

                        <div style="padding:11px;border:1px solid ${border};border-radius:8px;background:${subBg};display:flex;flex-direction:column;gap:8px;">
                            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                                <div>
                                    <span style="font-weight:800;font-size:12px;">📱 Telegram User Account (my.telegram.org · DPAPI Forever)</span>
                                    <div style="font-size:10.5px;color:${muted};margin-top:2px;">Full account control alongside bots + free MTProto calls to your main Telegram account.</div>
                                </div>
                                <span id="tv-ah-u-badge" style="padding:2px 8px;border-radius:999px;font-size:10.5px;font-weight:700;background:rgba(148,163,184,0.16);color:${muted};">Not Signed In</span>
                            </div>
                            <div style="display:grid;grid-template-columns:110px 1fr 1fr 1fr;gap:8px;">
                                <div>
                                    <label style="display:block;font-size:10.5px;font-weight:700;margin-bottom:3px;">API ID</label>
                                    <input id="tv-ah-u-apiid" type="password" placeholder="my.telegram.org" style="width:100%;height:29px;padding:0 7px;border-radius:6px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:11.5px;box-sizing:border-box;">
                                </div>
                                <div>
                                    <label style="display:block;font-size:10.5px;font-weight:700;margin-bottom:3px;">API Hash (DPAPI)</label>
                                    <input id="tv-ah-u-apihash" type="password" placeholder="Leave blank if cached" style="width:100%;height:29px;padding:0 7px;border-radius:6px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:11.5px;box-sizing:border-box;">
                                </div>
                                <div>
                                    <label style="display:block;font-size:10.5px;font-weight:700;margin-bottom:3px;">Caller Phone</label>
                                    <input id="tv-ah-u-phone" type="text" placeholder="+91..." style="width:100%;height:29px;padding:0 7px;border-radius:6px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:11.5px;box-sizing:border-box;">
                                </div>
                                <div>
                                    <label style="display:block;font-size:10.5px;font-weight:700;margin-bottom:3px;">Main Account to Call</label>
                                    <input id="tv-ah-u-target" type="text" placeholder="@main_username or ID" style="width:100%;height:29px;padding:0 7px;border-radius:6px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:11.5px;box-sizing:border-box;">
                                </div>
                            </div>
                            <div id="tv-ah-u-otp-row" style="display:none;grid-template-columns:130px 1fr auto;gap:8px;align-items:end;padding-top:2px;">
                                <div>
                                    <label style="display:block;font-size:10.5px;font-weight:700;margin-bottom:3px;">Telegram OTP Code</label>
                                    <input id="tv-ah-u-otp" type="text" placeholder="12345" style="width:100%;height:29px;padding:0 7px;border-radius:6px;border:1px solid #2962ff;background:${inpBg};color:${fg};font-size:11.5px;box-sizing:border-box;">
                                </div>
                                <div>
                                    <label style="display:block;font-size:10.5px;font-weight:700;margin-bottom:3px;">2FA Cloud Password (if enabled)</label>
                                    <input id="tv-ah-u-pw" type="password" placeholder="Optional 2FA password" style="width:100%;height:29px;padding:0 7px;border-radius:6px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:11.5px;box-sizing:border-box;">
                                </div>
                                <button id="tv-ah-u-verify" type="button" style="height:29px;padding:0 12px;border-radius:6px;border:none;background:#089981;color:#fff;font-size:11px;font-weight:800;cursor:pointer;">Verify &amp; Cache Session</button>
                            </div>
                            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                                    <button id="tv-ah-u-sendcode" type="button" style="height:28px;padding:0 10px;border-radius:6px;border:none;background:#2962ff;color:#fff;font-size:11px;font-weight:700;cursor:pointer;">Send OTP Login</button>
                                    <button id="tv-ah-u-ring" type="button" style="height:28px;padding:0 10px;border-radius:6px;border:1px solid rgba(242,54,69,0.45);background:rgba(242,54,69,0.12);color:#f23645;font-size:11px;font-weight:700;cursor:pointer;">📞 Ring Telegram Call</button>
                                    <button id="tv-ah-u-logout" type="button" style="height:28px;padding:0 10px;border-radius:6px;border:1px solid ${border};background:${bg};color:${muted};font-size:11px;font-weight:600;cursor:pointer;display:none;">Disconnect Session</button>
                                </div>
                                <div style="font-size:10px;color:${muted};">Send <code>/call_test</code>, <code>/status</code>, <code>/positions</code>, <code>/pnl</code> in Telegram DM too</div>
                            </div>
                            <div id="tv-ah-u-sendbar" style="display:none;grid-template-columns:150px 1fr auto;gap:6px;padding-top:4px;border-top:1px dashed ${border};">
                                <input id="tv-ah-u-msg-to" type="text" placeholder="@bot, @user, or me" style="height:28px;padding:0 7px;border-radius:6px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:11px;box-sizing:border-box;">
                                <input id="tv-ah-u-msg-txt" type="text" placeholder="Message / Bot command as user account…" style="height:28px;padding:0 7px;border-radius:6px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:11px;box-sizing:border-box;">
                                <button id="tv-ah-u-msg-send" type="button" style="height:28px;padding:0 10px;border-radius:6px;border:1px solid ${border};background:${bg};color:${fg};font-size:11px;font-weight:700;cursor:pointer;">Send as Account</button>
                            </div>
                        </div>

                        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                            <div>
                                <label style="display:block;font-size:11px;font-weight:700;margin-bottom:4px;">Telegram Bot Token <span style="color:${muted};font-weight:500;">(Optional · Topics &amp; Commands)</span></label>
                                <input id="tv-ah-token" type="password" placeholder="Leave blank to keep existing" style="width:100%;height:32px;padding:0 9px;border-radius:6px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:12px;box-sizing:border-box;">
                            </div>
                            <div>
                                <label style="display:block;font-size:11px;font-weight:700;margin-bottom:4px;">Allowed Chat / Group ID(s) <span style="color:${muted};font-weight:500;">(comma-separated)</span></label>
                                <input id="tv-ah-chats" type="text" placeholder="e.g. 123456789, -100987654321" style="width:100%;height:32px;padding:0 9px;border-radius:6px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:12px;box-sizing:border-box;">
                            </div>
                        </div>

                        <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;">
                            <div>
                                <label style="display:block;font-size:10.5px;color:${muted};font-weight:700;margin-bottom:3px;">MT5 Topic ID</label>
                                <input id="tv-ah-t-mt5" type="number" placeholder="Optional" style="width:100%;height:28px;padding:0 7px;border-radius:6px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:11.5px;box-sizing:border-box;">
                            </div>
                            <div>
                                <label style="display:block;font-size:10.5px;color:${muted};font-weight:700;margin-bottom:3px;">Fyers Topic ID</label>
                                <input id="tv-ah-t-fyers" type="number" placeholder="Optional" style="width:100%;height:28px;padding:0 7px;border-radius:6px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:11.5px;box-sizing:border-box;">
                            </div>
                            <div>
                                <label style="display:block;font-size:10.5px;color:${muted};font-weight:700;margin-bottom:3px;">Strategy Topic ID</label>
                                <input id="tv-ah-t-strat" type="number" placeholder="Optional" style="width:100%;height:28px;padding:0 7px;border-radius:6px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:11.5px;box-sizing:border-box;">
                            </div>
                            <div>
                                <label style="display:block;font-size:10.5px;color:${muted};font-weight:700;margin-bottom:3px;">System Topic ID</label>
                                <input id="tv-ah-t-sys" type="number" placeholder="Optional" style="width:100%;height:28px;padding:0 7px;border-radius:6px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:11.5px;box-sizing:border-box;">
                            </div>
                        </div>

                        <div style="padding:10px;border:1px solid ${border};border-radius:8px;background:${subBg};display:flex;flex-direction:column;gap:8px;">
                            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                                <span style="font-weight:800;font-size:12px;">Urgent Call Trigger &amp; Severity Routing</span>
                                <div style="display:flex;gap:6px;">
                                    <select id="tv-ah-call-sev" style="height:26px;padding:0 6px;border-radius:5px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:11px;">
                                        <option value="CRITICAL">Call On: CRITICAL only (Recommended)</option>
                                        <option value="HIGH">Call On: HIGH + CRITICAL</option>
                                    </select>
                                    <select id="tv-ah-min-sev" style="height:26px;padding:0 6px;border-radius:5px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:11px;">
                                        <option value="LOW">Msg Min: LOW (All)</option>
                                        <option value="NORMAL">Msg Min: NORMAL+</option>
                                        <option value="HIGH">Msg Min: HIGH+</option>
                                        <option value="CRITICAL">Msg Min: CRITICAL</option>
                                    </select>
                                </div>
                            </div>
                            <input id="tv-ah-call-url" type="password" placeholder="Optional PSTN/Twilio Voice Webhook URL (leave blank to use free Telegram User MTProto call)" style="width:100%;height:30px;padding:0 8px;border-radius:6px;border:1px solid ${border};background:${inpBg};color:${fg};font-size:11px;box-sizing:border-box;">
                        </div>

                        <div style="padding:9px 10px;border:1px dashed ${border};border-radius:8px;font-size:11px;color:${muted};">
                            <div style="font-weight:700;color:${fg};margin-bottom:3px;">External / Strategy Notification Endpoint:</div>
                            <code id="tv-ah-webhook-hint" style="word-break:break-all;font-size:10.5px;">POST ${this._esc(ep ? ep.url : 'https://your-bridge:8000')}/api/alerts/notify (Header: X-Bridge-Key)</code>
                        </div>

                        <div id="tv-ah-recent" style="max-height:130px;overflow-y:auto;border:1px solid ${border};border-radius:8px;padding:8px;background:${subBg};font-size:11px;color:${muted};">Loading alert history…</div>
                    </div>
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 16px;border-top:1px solid ${border};background:${subBg};flex-wrap:wrap;">
                        <div style="display:flex;gap:6px;">
                            <button id="tv-ah-test-msg" type="button" style="height:30px;padding:0 11px;border-radius:6px;border:1px solid ${border};background:${bg};color:${fg};font-size:11.5px;font-weight:700;cursor:pointer;">Test Alert Msg</button>
                            <button id="tv-ah-test-call" type="button" style="height:30px;padding:0 11px;border-radius:6px;border:1px solid rgba(242,54,69,0.45);background:rgba(242,54,69,0.12);color:#f23645;font-size:11.5px;font-weight:700;cursor:pointer;">📞 Test Urgent Alert + Call</button>
                        </div>
                        <div style="display:flex;gap:8px;">
                            <button id="tv-ah-cancel" type="button" style="height:30px;padding:0 12px;border-radius:6px;border:1px solid ${border};background:${bg};color:${fg};font-size:11.5px;font-weight:700;cursor:pointer;">Close</button>
                            <button id="tv-ah-save" type="button" style="height:30px;padding:0 15px;border-radius:6px;border:none;background:#2962ff;color:#fff;font-size:11.5px;font-weight:800;cursor:pointer;">Save Encrypted Config</button>
                        </div>
                    </div>
                </div>
            `;

            const card = modal.querySelector('#tv-alerts-hub-card');
            if (card) card.onclick = (e) => e.stopPropagation();
            const hideFn = () => { modal.style.display = 'none'; };
            modal.querySelector('#tv-ah-close').onclick = hideFn;
            modal.querySelector('#tv-ah-cancel').onclick = hideFn;

            const resolveCurrentTarget = () => {
                const sel = modal.querySelector('#tv-ah-ep');
                if (sel && sel.value) {
                    this.selectedEndpointId = sel.value;
                    return this.resolveEndpoint(sel.value);
                }
                const customIn = modal.querySelector('#tv-ah-custom-url');
                const customUrl = customIn ? customIn.value.trim() : '';
                return customUrl ? { url: customUrl, apiKey: '' } : this.resolveEndpoint();
            };

            const loadState = async () => {
                const target = resolveCurrentTarget();
                const pill = modal.querySelector('#tv-ah-status-pill');
                const recentBox = modal.querySelector('#tv-ah-recent');
                const manualKey = (modal.querySelector('#tv-ah-apikey')?.value || '').trim();
                const hint = modal.querySelector('#tv-ah-webhook-hint');
                if (hint) hint.textContent = `POST ${target ? target.url : 'https://your-bridge:8000'}/api/alerts/notify (Header: X-Bridge-Key)`;
                if (!target || !target.url) {
                    if (pill) { pill.textContent = 'No Bridge Connected'; pill.style.color = '#f23645'; }
                    if (recentBox) recentBox.textContent = 'Connect an MT5 bridge endpoint to configure Telegram & view alert history.';
                    return;
                }
                const { cfg, recent } = await this._fetchConfigAndRecent(target, manualKey);
                if (cfg && cfg.success) {
                    const u = cfg.telegram_user || {};
                    const uBadge = modal.querySelector('#tv-ah-u-badge');
                    const uOtpRow = modal.querySelector('#tv-ah-u-otp-row');
                    const uLogoutBtn = modal.querySelector('#tv-ah-u-logout');
                    const uSendBar = modal.querySelector('#tv-ah-u-sendbar');
                    const uApiId = modal.querySelector('#tv-ah-u-apiid');
                    const uApiHash = modal.querySelector('#tv-ah-u-apihash');
                    const uPhone = modal.querySelector('#tv-ah-u-phone');
                    const uTarget = modal.querySelector('#tv-ah-u-target');
                    if (u.has_api_creds && uApiId && u.api_id_preview) uApiId.placeholder = `Saved (${u.api_id_preview})`;
                    if (u.has_api_creds && uApiHash) uApiHash.placeholder = 'DPAPI cached (blank to keep)';
                    if (uPhone && u.phone_masked) uPhone.placeholder = `Saved (${u.phone_masked})`;
                    if (uTarget && u.call_target && !uTarget.value) uTarget.value = u.call_target;
                    if (u.configured && u.authorized) {
                        const handle = (u.profile && u.profile.username) ? `@${u.profile.username}` : ((u.profile && u.profile.first_name) || 'Signed In');
                        if (uBadge) {
                            uBadge.textContent = `● Connected (${handle} · DPAPI Cached)`;
                            uBadge.style.color = '#089981';
                            uBadge.style.background = 'rgba(8,153,129,0.14)';
                        }
                        if (uOtpRow) uOtpRow.style.display = 'none';
                        if (uLogoutBtn) uLogoutBtn.style.display = 'inline-block';
                        if (uSendBar) uSendBar.style.display = 'grid';
                    } else if (u.pending_otp) {
                        if (uBadge) {
                            uBadge.textContent = u.needs_password ? '2FA Password Needed' : 'Enter Telegram OTP';
                            uBadge.style.color = '#d97706';
                            uBadge.style.background = 'rgba(245,158,11,0.16)';
                        }
                        if (uOtpRow) uOtpRow.style.display = 'grid';
                        if (uLogoutBtn) uLogoutBtn.style.display = 'none';
                        if (uSendBar) uSendBar.style.display = 'none';
                    } else {
                        if (uBadge) {
                            uBadge.textContent = u.has_api_creds ? 'Session Not Signed In' : 'Not Signed In';
                            uBadge.style.color = muted;
                            uBadge.style.background = 'rgba(148,163,184,0.16)';
                        }
                        if (uLogoutBtn) uLogoutBtn.style.display = 'none';
                        if (uSendBar) uSendBar.style.display = 'none';
                    }

                    if (pill) {
                        const botLabel = cfg.bot_token_masked ? `Bot ${cfg.bot_token_masked}` : '';
                        const usrLabel = u.configured ? 'User API Active' : '';
                        pill.textContent = cfg.configured ? (`Active · ${[usrLabel, botLabel].filter(Boolean).join(' + ')}`) : 'Not Configured';
                        pill.style.color = cfg.configured ? '#089981' : '#d97706';
                        pill.style.background = cfg.configured ? 'rgba(8,153,129,0.14)' : 'rgba(245,158,11,0.16)';
                    }
                    const tokIn = modal.querySelector('#tv-ah-token');
                    if (tokIn && cfg.bot_token_masked) tokIn.placeholder = `Saved: ${cfg.bot_token_masked} (leave blank to keep)`;
                    const callIn = modal.querySelector('#tv-ah-call-url');
                    if (callIn && cfg.urgent_call_masked) callIn.placeholder = `Saved Webhook: ${cfg.urgent_call_masked} (leave blank to keep)`;
                    const t = cfg.topics || {};
                    if (t.mt5) modal.querySelector('#tv-ah-t-mt5').value = t.mt5;
                    if (t.fyers) modal.querySelector('#tv-ah-t-fyers').value = t.fyers;
                    if (t.strategy) modal.querySelector('#tv-ah-t-strat').value = t.strategy;
                    if (t.system) modal.querySelector('#tv-ah-t-sys').value = t.system;
                    const p = cfg.alert_prefs || {};
                    if (p.min_severity) modal.querySelector('#tv-ah-min-sev').value = p.min_severity;
                    if (p.urgent_call_min_severity) modal.querySelector('#tv-ah-call-sev').value = p.urgent_call_min_severity;
                } else if (pill) {
                    pill.textContent = 'Unauthorized / Offline';
                    pill.style.color = '#f23645';
                }
                if (recent && Array.isArray(recent.alerts) && recentBox) {
                    recentBox.innerHTML = recent.alerts.length
                        ? recent.alerts.map((a) => `<div style="display:flex;justify-content:space-between;gap:8px;padding:3px 0;border-bottom:1px solid ${border};"><span><b>[${this._esc(a.severity)}]</b> ${this._esc(a.title)} — ${this._esc(a.message)}</span><span style="flex-shrink:0;opacity:0.75;">${this._esc(a.status)}</span></div>`).join('')
                        : 'No alerts recorded yet.';
                }
            };

            const epSel = modal.querySelector('#tv-ah-ep');
            if (epSel) epSel.onchange = loadState;

            const getEncryptFn = (target, manualKey) => async (val) => {
                if (!val) return undefined;
                const effKey = manualKey || (target && target.apiKey) || (window.MT5API && window.MT5API.apiKey) || '';
                if (effKey && window.MT5API && typeof window.MT5API.encryptE2EPayload === 'function') {
                    return await window.MT5API.encryptE2EPayload(val, effKey);
                }
                return val;
            };

            const postJson = async (target, manualKey, path, payload) => {
                return await fetch(`${target.url.replace(/\/+$/, '')}${path}`, {
                    method: 'POST',
                    headers: this._buildHeaders(target, manualKey),
                    body: JSON.stringify(payload || {})
                }).then((r) => r.json()).catch((err) => ({ success: false, error: err.message }));
            };

            const notify = (ok, okMsg, errMsg) => {
                if (window.TVNotify) {
                    window.TVNotify.show({
                        type: ok ? 'success' : 'error',
                        message: ok ? okMsg : errMsg
                    });
                }
            };

            modal.querySelector('#tv-ah-u-sendcode').onclick = async () => {
                const target = resolveCurrentTarget();
                if (!target || !target.url) return;
                const manualKey = (modal.querySelector('#tv-ah-apikey')?.value || '').trim();
                const encryptVal = getEncryptFn(target, manualKey);
                const apiId = modal.querySelector('#tv-ah-u-apiid').value.trim();
                const apiHash = modal.querySelector('#tv-ah-u-apihash').value.trim();
                const phone = modal.querySelector('#tv-ah-u-phone').value.trim();
                const callTarget = modal.querySelector('#tv-ah-u-target').value.trim();
                const res = await postJson(target, manualKey, '/api/alerts/telegram_user/send_code', {
                    api_id: apiId ? await encryptVal(apiId) : undefined,
                    api_hash: apiHash ? await encryptVal(apiHash) : undefined,
                    phone: phone ? await encryptVal(phone) : undefined,
                    call_target: callTarget || undefined
                });
                notify(res.success, res.message || 'OTP sent to Telegram app', res.error || res.detail || 'Send OTP failed');
                if (res.success || res.pending_otp) {
                    const row = modal.querySelector('#tv-ah-u-otp-row');
                    if (row) row.style.display = 'grid';
                    loadState();
                }
            };

            modal.querySelector('#tv-ah-u-verify').onclick = async () => {
                const target = resolveCurrentTarget();
                if (!target || !target.url) return;
                const manualKey = (modal.querySelector('#tv-ah-apikey')?.value || '').trim();
                const encryptVal = getEncryptFn(target, manualKey);
                const code = modal.querySelector('#tv-ah-u-otp').value.trim();
                const pw = modal.querySelector('#tv-ah-u-pw').value;
                const callTarget = modal.querySelector('#tv-ah-u-target').value.trim();
                const res = await postJson(target, manualKey, '/api/alerts/telegram_user/verify_code', {
                    code: code ? await encryptVal(code) : '',
                    password: pw ? await encryptVal(pw) : '',
                    call_target: callTarget || undefined
                });
                notify(res.success, res.message || 'Telegram session cached forever via DPAPI', res.error || res.detail || 'OTP verification failed');
                if (res.needs_password) {
                    const pwIn = modal.querySelector('#tv-ah-u-pw');
                    if (pwIn) pwIn.focus();
                }
                if (res.success) loadState();
            };

            modal.querySelector('#tv-ah-u-logout').onclick = async () => {
                const target = resolveCurrentTarget();
                if (!target || !target.url) return;
                const manualKey = (modal.querySelector('#tv-ah-apikey')?.value || '').trim();
                const res = await postJson(target, manualKey, '/api/alerts/telegram_user/logout', { clear_api_creds: false });
                notify(res.success, res.message || 'Session cleared', res.error || 'Logout failed');
                loadState();
            };

            modal.querySelector('#tv-ah-u-ring').onclick = async () => {
                const target = resolveCurrentTarget();
                if (!target || !target.url) return;
                const manualKey = (modal.querySelector('#tv-ah-apikey')?.value || '').trim();
                const callTarget = modal.querySelector('#tv-ah-u-target').value.trim();
                const res = await postJson(target, manualKey, '/api/alerts/telegram_user/call', {
                    target: callTarget || undefined,
                    ring_seconds: 22,
                    reason: 'Manual urgent ring test from Trading Hub'
                });
                notify(res.success, res.message || 'Ringing main Telegram account…', res.error || 'Call failed');
            };

            modal.querySelector('#tv-ah-u-msg-send').onclick = async () => {
                const target = resolveCurrentTarget();
                if (!target || !target.url) return;
                const manualKey = (modal.querySelector('#tv-ah-apikey')?.value || '').trim();
                const msgTo = modal.querySelector('#tv-ah-u-msg-to').value.trim() || 'me';
                const msgTxt = modal.querySelector('#tv-ah-u-msg-txt').value.trim();
                if (!msgTxt) return;
                const res = await postJson(target, manualKey, '/api/alerts/telegram_user/send_message', { target: msgTo, text: msgTxt });
                notify(res.success, `Sent as Telegram user to ${msgTo}`, res.error || 'Send failed');
                if (res.success) modal.querySelector('#tv-ah-u-msg-txt').value = '';
            };

            modal.querySelector('#tv-ah-save').onclick = async () => {
                const target = resolveCurrentTarget();
                if (!target || !target.url) return;
                const manualKey = (modal.querySelector('#tv-ah-apikey')?.value || '').trim();
                const encryptVal = getEncryptFn(target, manualKey);
                const rawTok = modal.querySelector('#tv-ah-token').value.trim();
                const rawChats = modal.querySelector('#tv-ah-chats').value.trim();
                const rawCall = modal.querySelector('#tv-ah-call-url').value.trim();
                const callTarget = modal.querySelector('#tv-ah-u-target').value.trim();
                const topics = {};
                const addTop = (k, id) => {
                    const v = parseInt(modal.querySelector(id).value, 10);
                    if (v > 0) topics[k] = v;
                };
                addTop('mt5', '#tv-ah-t-mt5');
                addTop('fyers', '#tv-ah-t-fyers');
                addTop('strategy', '#tv-ah-t-strat');
                addTop('system', '#tv-ah-t-sys');

                const body = {
                    telegram_topics: topics,
                    telegram_user_call_target: callTarget,
                    alert_prefs: {
                        min_severity: modal.querySelector('#tv-ah-min-sev').value,
                        urgent_call_min_severity: modal.querySelector('#tv-ah-call-sev').value,
                        urgent_call_enabled: true
                    }
                };
                if (rawTok) body.telegram_bot_token = await encryptVal(rawTok);
                if (rawChats) body.telegram_chat_ids = rawChats.split(',').map((s) => s.trim()).filter(Boolean);
                if (rawCall) body.urgent_call_url = await encryptVal(rawCall);

                const res = await postJson(target, manualKey, '/api/alerts/config', body);
                notify(res.success, 'Telegram & Urgent Call config saved cleanly (DPAPI encrypted)', res.detail || res.message || res.error || 'Save failed');
                if (res.success) loadState();
            };

            const triggerTest = async (triggerCall) => {
                const target = resolveCurrentTarget();
                if (!target || !target.url) return;
                const manualKey = (modal.querySelector('#tv-ah-apikey')?.value || '').trim();
                const res = await fetch(`${target.url.replace(/\/+$/, '')}/api/alerts/test`, {
                    method: 'POST',
                    headers: this._buildHeaders(target, manualKey),
                    body: JSON.stringify({ trigger_call: triggerCall })
                }).then((r) => r.json()).catch((err) => ({ success: false, message: err.message }));
                if (window.TVNotify) {
                    window.TVNotify.show({
                        type: res.success ? 'info' : 'error',
                        message: res.success ? (triggerCall ? 'Test alert + urgent call dispatched' : 'Test Telegram notification queued') : (res.detail || res.message || 'Test failed')
                    });
                }
                setTimeout(loadState, 900);
            };
            modal.querySelector('#tv-ah-test-msg').onclick = () => triggerTest(false);
            modal.querySelector('#tv-ah-test-call').onclick = () => triggerTest(true);

            loadState();
        }
    }

    window.TVAlertsHub = new TradingAlertsHub();
})(window);
