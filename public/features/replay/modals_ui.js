/**
 * Bar Replay Modal Prompts (Rewind Choice, Exit with Queued Orders, Jump to Date)
 */
(function (window) {
    'use strict';

    window.TVReplayMixins = window.TVReplayMixins || [];
    window.TVReplayMixins.push(function installModalsMixin(proto) {
        const M = window.TVReplayMath;
        const { escHtml, cleanSymName, fmtIstClock, toIstShiftedDate, parseIstIsoToSec } = M;

        Object.assign(proto, {
            async _promptRewindChoice(targetSec, conf) {
                return new Promise((resolve) => {
                    const ex = document.getElementById('tv-replay-rewind-modal');
                    if (ex) ex.remove();
                    const { isDark } = this.getTheme();
                    const bg = isDark ? '#1e222d' : '#ffffff';
                    const hoverBg = isDark ? '#2a2e39' : '#f0f3fa';
                    const border = isDark ? '#2a2e39' : '#e0e3eb';
                    const fg = isDark ? '#d1d4dc' : '#131722';
                    const muted = '#787b86';
                    const symLabel = escHtml(conf?.symbol || cleanSymName(this.symbol) || 'This Ticker');
                    const futureOrdersCnt = Number(conf?.futureActions || 0) || Number(conf?.futurePending || 0);
                    const canTT = conf?.canTimeTravel !== undefined ? Boolean(conf.canTimeTravel) : (futureOrdersCnt > 0);
                    const otherOpen = Number(conf?.otherTickersOpen || 0);
                    const otherPending = Number(conf?.otherTickersPending || 0);
                    const hasOtherActive = (otherOpen + otherPending) > 0;
                    const otherSyms = Array.isArray(conf?.otherActiveSymbols) && conf.otherActiveSymbols.length
                        ? conf.otherActiveSymbols.slice(0, 3).join(', ') + (conf.otherActiveSymbols.length > 3 ? '…' : '')
                        : 'other tickers';

                    const anchorEl = this._barEl?.querySelector('#tv-rp-cut') || this._barEl;
                    const winW = window.innerWidth || 1200;
                    const winH = window.innerHeight || 800;
                    const estW = Math.min(332, Math.max(240, winW - 16));
                    let leftPx = Math.round((winW - estW) / 2);
                    let bottomPx = 92;
                    if (anchorEl && anchorEl.getBoundingClientRect) {
                        const r = anchorEl.getBoundingClientRect();
                        if (r.width > 0 && r.height > 0) {
                            leftPx = Math.max(8, Math.min(winW - estW - 8, Math.round(r.left)));
                            bottomPx = Math.max(48, Math.min(winH - 120, Math.round(winH - r.top + 8)));
                        }
                    }

                    const parts = [];
                    if (Number(conf?.futureOpen || 0) > 0) parts.push(`Open ${conf.futureOpen}`);
                    if (Number(conf?.futurePending || 0) > 0) parts.push(`Pending ${conf.futurePending}`);
                    if (Number(conf?.futureClosed || 0) > 0) parts.push(`Closed ${conf.futureClosed}`);
                    if (!parts.length && Number(conf?.futureActions || 0) > 0) parts.push(`Actions ${conf.futureActions}`);

                    const m = document.createElement('div');
                    m.id = 'tv-replay-rewind-modal';
                    m.setAttribute('role', 'dialog');
                    m.style.cssText = `
                        position:fixed;left:${leftPx}px;bottom:${bottomPx}px;z-index:100095;
                        width:${estW}px;max-width:calc(100vw - 16px);max-height:min(390px,70vh);overflow-y:auto;
                        background:${bg};color:${fg};border:1px solid ${border};border-radius:8px;
                        padding:6px;box-shadow:0 8px 28px rgba(0,0,0,0.22);
                        font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif;font-size:13px;
                        pointer-events:auto;box-sizing:border-box;
                    `;
                    m.innerHTML = `
                        <style>
                            #tv-replay-rewind-modal .tv-rr-row {
                                all:unset;box-sizing:border-box;width:100%;display:flex;align-items:flex-start;gap:8px;
                                padding:7px 9px;border-radius:6px;cursor:pointer;text-align:left;color:${fg};
                                transition:background-color 60ms ease;
                            }
                            #tv-replay-rewind-modal .tv-rr-row:hover { background:${hoverBg}; }
                            #tv-replay-rewind-modal .tv-rr-ico { width:18px;text-align:center;flex-shrink:0;font-size:13px;line-height:1.35; }
                            #tv-replay-rewind-modal .tv-rr-main { flex:1;min-width:0; }
                            #tv-replay-rewind-modal .tv-rr-title { font-size:12.5px;font-weight:600;line-height:1.3; }
                            #tv-replay-rewind-modal .tv-rr-sub { font-size:11px;color:${muted};line-height:1.3;margin-top:2px; }
                            #tv-replay-rewind-modal .tv-rr-x { all:unset;width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;border-radius:4px;cursor:pointer;color:${muted};font-size:13px;flex-shrink:0; }
                            #tv-replay-rewind-modal .tv-rr-x:hover { background:${hoverBg};color:${fg}; }
                        </style>
                        <div style="padding:3px 6px 5px;display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
                            <div style="min-width:0;">
                                <div style="font-size:11px;font-weight:600;letter-spacing:0.4px;color:${muted};text-transform:uppercase;">Rewind · ${symLabel}</div>
                                <div style="font-size:11.5px;color:${muted};margin-top:2px;">${escHtml(fmtIstClock(targetSec * 1000))}${parts.length ? ` · ${parts.join(' · ')}` : ''}</div>
                            </div>
                            <button type="button" id="tv-rr-cancel" class="tv-rr-x" title="Cancel jump (Esc)">✕</button>
                        </div>
                        <div style="height:1px;background:${border};margin:2px 4px 4px;"></div>
                        ${canTT ? `
                        <button type="button" id="tv-rr-timetravel" class="tv-rr-row">
                            <span class="tv-rr-ico" style="color:#f59e0b;">⏳</span>
                            <span class="tv-rr-main">
                                <span class="tv-rr-title" style="color:${isDark ? '#fbbf24' : '#b45309'};">Keep &amp; Re-run Future Orders</span>
                                <span class="tv-rr-sub" style="display:block;">Time-Travel ${futureOrdersCnt} order${futureOrdersCnt > 1 ? 's' : ''} · add/net new trades</span>
                            </span>
                        </button>` : ''}
                        <button type="button" id="tv-rr-revert" class="tv-rr-row">
                            <span class="tv-rr-ico">↺</span>
                            <span class="tv-rr-main">
                                <span class="tv-rr-title">Clean After Target Date</span>
                                <span class="tv-rr-sub" style="display:block;">Revert ${symLabel} only · keep pre-cutoff trades</span>
                            </span>
                        </button>
                        <button type="button" id="tv-rr-clean-sym" class="tv-rr-row">
                            <span class="tv-rr-ico">🗑</span>
                            <span class="tv-rr-main">
                                <span class="tv-rr-title">Clean Full ${symLabel} Record</span>
                                <span class="tv-rr-sub" style="display:block;">Fresh start for this ticker only</span>
                            </span>
                        </button>
                        <div style="height:1px;background:${border};margin:4px 4px;"></div>
                        <button type="button" id="tv-rr-wipe" class="tv-rr-row">
                            <span class="tv-rr-ico" style="color:#f23645;">🧹</span>
                            <span class="tv-rr-main">
                                <span id="tv-rr-wipe-title" class="tv-rr-title" style="color:#f23645;">Clean Full Record (All Tickers)</span>
                                <span id="tv-rr-wipe-sub" class="tv-rr-sub" style="display:block;">${hasOtherActive
                                    ? `<span style="color:#f59e0b;font-weight:600;">⚠ Warns: ${otherOpen} open, ${otherPending} pending on ${escHtml(otherSyms)}</span>`
                                    : 'Fresh start across every ticker'}</span>
                            </span>
                        </button>
                    `;
                    document.body.appendChild(m);

                    let settled = false;
                    let wipeArmed = false;
                    const finish = (val) => {
                        if (settled) return;
                        settled = true;
                        document.removeEventListener('mousedown', onOut, true);
                        document.removeEventListener('keydown', onKey, true);
                        try { m.remove(); } catch (_) {}
                        resolve(val);
                    };
                    const onOut = (ev) => {
                        if (m && !m.contains(ev.target)) finish(null);
                    };
                    const onKey = (ev) => {
                        if (ev.key === 'Escape') { ev.stopPropagation(); finish(null); }
                    };
                    setTimeout(() => {
                        if (!settled) {
                            document.addEventListener('mousedown', onOut, true);
                            document.addEventListener('keydown', onKey, true);
                        }
                    }, 0);

                    const ttBtn = m.querySelector('#tv-rr-timetravel');
                    if (ttBtn) ttBtn.onclick = () => finish('time_travel');
                    m.querySelector('#tv-rr-revert').onclick = () => finish('revert_ticker');
                    m.querySelector('#tv-rr-clean-sym').onclick = () => finish('clean_ticker');
                    m.querySelector('#tv-rr-wipe').onclick = (e) => {
                        e.stopPropagation();
                        if (hasOtherActive && !wipeArmed) {
                            wipeArmed = true;
                            const tEl = m.querySelector('#tv-rr-wipe-title');
                            const sEl = m.querySelector('#tv-rr-wipe-sub');
                            if (tEl) tEl.textContent = `⚠ Confirm Wipe All (${otherOpen} open, ${otherPending} pending)?`;
                            if (sEl) sEl.innerHTML = `<span style="color:#f23645;font-weight:600;">Click again to erase ${escHtml(otherSyms)} too</span>`;
                            return;
                        }
                        finish('wipe_all');
                    };
                    m.querySelector('#tv-rr-cancel').onclick = () => finish(null);
                });
            },

            _promptExitWithFutureOrders(targets, anchorEl = null) {
                return new Promise((resolve) => {
                    const old = document.getElementById('tv-replay-exit-modal');
                    if (old) old.remove();
                    const { isDark } = this.getTheme();
                    const bg = isDark ? '#1e222d' : '#ffffff';
                    const border = isDark ? '#2a2e39' : '#e0e3eb';
                    const fg = isDark ? '#d1d4dc' : '#131722';
                    const muted = '#787b86';
                    const totalQ = (targets || []).reduce((s, t) => s + Number(t.queuedCount || 0), 0);
                    const pt = window.PaperTrading;
                    const sym = String(this.symbol || window.TradeUIInstance?.currentSymbol || '').trim();
                    const qNow = pt?.getQueuedFutureOrders?.(sym) || [];
                    const nextEta = qNow.length > 0 ? this.getQueuedActionEta(qNow[0].ts, sym) : null;

                    const wrap = document.createElement('div');
                    wrap.id = 'tv-replay-exit-modal';
                    wrap.style.cssText = `
                        position:fixed;left:50%;bottom:54px;transform:translateX(-50%);
                        width:min(368px,calc(100vw - 24px));z-index:100110;pointer-events:auto;
                        font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif;
                    `;
                    try {
                        const liveA = anchorEl || this._barEl?.querySelector('#tv-rp-realtime') || this._barEl;
                        if (liveA && typeof liveA.getBoundingClientRect === 'function') {
                            const r = liveA.getBoundingClientRect();
                            if (r && r.width > 0) {
                                const w = Math.min(368, (window.innerWidth || 1200) - 24);
                                const left = Math.max(12, Math.min((window.innerWidth || 1200) - w - 12, Math.round(r.left + r.width / 2 - w / 2)));
                                const bot = Math.max(52, Math.round((window.innerHeight || 800) - r.top + 8));
                                wrap.style.left = `${left}px`;
                                wrap.style.bottom = `${bot}px`;
                                wrap.style.transform = 'none';
                            }
                        }
                    } catch (_) {}

                    wrap.innerHTML = `
                        <style>
                            #tv-replay-exit-modal .tv-re-card {
                                width:100%;background:${bg};color:${fg};border:1px solid ${border};border-radius:10px;
                                padding:12px 14px;box-shadow:0 12px 36px rgba(0,0,0,0.28);
                            }
                            #tv-replay-exit-modal .tv-re-btn {
                                width:100%;text-align:left;padding:8px 10px;border-radius:6px;border:1px solid ${border};
                                background:${isDark ? '#2a2e39' : '#f8fafc'};color:${fg};cursor:pointer;margin-top:7px;
                                transition:background-color 80ms ease,border-color 80ms ease;font-family:inherit;
                            }
                            #tv-replay-exit-modal .tv-re-btn:hover { background:${isDark ? '#363a45' : '#f0f3fa'}; }
                            #tv-replay-exit-modal .tv-re-title { font-size:12px;font-weight:700;display:block; }
                            #tv-replay-exit-modal .tv-re-sub { font-size:10.5px;color:${muted};display:block;margin-top:2px;line-height:1.35; }
                        </style>
                        <div class="tv-re-card">
                            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;">
                                <div style="font-size:13px;font-weight:700;">⏳ End Replay with ${totalQ} Queued Order${totalQ > 1 ? 's' : ''}?</div>
                                <button type="button" id="tv-re-close" style="all:unset;cursor:pointer;color:${muted};font-size:14px;padding:2px 4px;">✕</button>
                            </div>
                            <div style="font-size:11.5px;color:${muted};line-height:1.4;">
                                You still have <b>${totalQ}</b> future order${totalQ > 1 ? 's' : ''} queued in Time-Travel${nextEta ? ` (<strong style="color:#f59e0b;font-variant-numeric:tabular-nums;">Next in ${escHtml(nextEta.barsText)} · ${escHtml(nextEta.dhmText)}</strong>)` : ''}.
                            </div>
                            <button type="button" class="tv-re-btn" id="tv-re-exec" style="border-color:rgba(41,98,255,0.5);background:${isDark ? 'rgba(41,98,255,0.14)' : 'rgba(41,98,255,0.08)'};">
                                <span class="tv-re-title" style="color:${isDark ? '#60a5fa' : '#2962ff'};">⏩ Execute Queued Orders &amp; Go Live</span>
                                <span class="tv-re-sub">Chronologically replay queued orders + SL/TP/limit fills right up to real-time.</span>
                            </button>
                            <button type="button" class="tv-re-btn" id="tv-re-drop" style="border-color:rgba(245,158,11,0.45);background:${isDark ? 'rgba(245,158,11,0.10)' : 'rgba(245,158,11,0.07)'};">
                                <span class="tv-re-title" style="color:#f59e0b;">🗑 Discard Queued Orders &amp; Go Live</span>
                                <span class="tv-re-sub">Drop remaining queued future orders; only catch up your active open/pending trades.</span>
                            </button>
                            <button type="button" class="tv-re-btn" id="tv-re-cancel" style="text-align:center;font-weight:600;font-size:12px;">Stay in Replay</button>
                        </div>
                    `;
                    document.body.appendChild(wrap);
                    let done = false;
                    const finish = (choice) => {
                        if (done) return;
                        done = true;
                        document.removeEventListener('mousedown', onOut, true);
                        document.removeEventListener('keydown', onEsc, true);
                        wrap.remove();
                        resolve(choice);
                    };
                    const onOut = (ev) => { if (!wrap.contains(ev.target)) finish(null); };
                    const onEsc = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); finish(null); } };
                    setTimeout(() => {
                        document.addEventListener('mousedown', onOut, true);
                        document.addEventListener('keydown', onEsc, true);
                    }, 0);
                    wrap.querySelector('#tv-re-exec').onclick = () => finish('execute');
                    wrap.querySelector('#tv-re-drop').onclick = () => finish('discard');
                    wrap.querySelector('#tv-re-cancel').onclick = () => finish(null);
                    wrap.querySelector('#tv-re-close').onclick = () => finish(null);
                });
            },

            openDateJumpModal() {
                this.startMode = 'date';
                const ex = document.getElementById('tv-replay-date-modal');
                if (ex) ex.remove();
                const { isDark } = this.getTheme();
                const bg = isDark ? '#131722' : '#ffffff';
                const cardBg = isDark ? '#1e222d' : '#f8fafc';
                const border = isDark ? '#2a2e39' : '#d1d5db';
                const fg = isDark ? '#e5e7eb' : '#131722';
                const muted = isDark ? '#9ca3af' : '#64748b';

                const defMs = this.active && this.cutoffSec > 0 ? this.cutoffSec * 1000 : (Date.now() - 30 * 86400 * 1000);
                const dObj = toIstShiftedDate(defMs);
                const p = (n) => String(n).padStart(2, '0');
                const defIso = `${dObj.getUTCFullYear()}-${p(dObj.getUTCMonth() + 1)}-${p(dObj.getUTCDate())}T${p(dObj.getUTCHours())}:${p(dObj.getUTCMinutes())}`;

                const presets = [
                    ['1990', '1990-01-02T09:15'], ['2000', '2000-01-03T09:15'], ['2008', '2008-01-02T09:15'],
                    ['2015', '2015-01-02T09:15'], ['2020', '2020-03-02T09:15'],
                    ['1Y Ago', Math.floor((Date.now() - 365 * 86400 * 1000) / 1000)],
                    ['6M Ago', Math.floor((Date.now() - 180 * 86400 * 1000) / 1000)],
                    ['1M Ago', Math.floor((Date.now() - 30 * 86400 * 1000) / 1000)],
                    ['1W Ago', Math.floor((Date.now() - 7 * 86400 * 1000) / 1000)]
                ];

                let savedCursorHtml = '';
                try {
                    if (window.PaperTrading && window.PaperTrading.isTabPaperMode && window.PaperTrading.isTabPaperMode()) {
                        const acc = window.PaperTrading.getAccountById();
                        const sc = window.PaperTrading.getActiveScope(acc.id);
                        const hot = window.PaperTrading._ensureScopeHot(acc.id, sc);
                        if (hot && hot.replayCursorSec > 0) {
                            savedCursorHtml = `<button type="button" id="tv-rd-resume" style="width:100%;padding:8px;border-radius:7px;border:1px solid #7c3aed;background:rgba(124,58,237,0.14);color:#a78bfa;font-weight:800;font-size:12px;cursor:pointer;margin-bottom:10px;">▶ Resume "${escHtml(acc.name)}" at ${fmtIstClock(hot.replayCursorSec * 1000)}</button>`;
                        }
                    }
                } catch (_) {}

                const m = document.createElement('div');
                m.id = 'tv-replay-date-modal';
                m.style.cssText = 'position:fixed;inset:0;z-index:100096;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;padding:12px;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif;';
                m.onclick = (e) => { if (e.target === m) m.remove(); };
                const hoverBg = isDark ? '#2a2e39' : '#f0f3fa';
                const activeBg = isDark ? '#363a45' : '#e0e3eb';
                m.innerHTML = `
                    <style>
                        #tv-replay-date-modal * { box-sizing:border-box; }
                        #tv-replay-date-modal .tv-rd-card { width:400px;max-width:calc(100vw - 16px);max-height:calc(100dvh - 16px);overflow-y:auto;background:${bg};color:${fg};border:1px solid ${border};border-radius:10px;padding:14px 16px;box-shadow:0 16px 40px rgba(0,0,0,0.36); }
                        #tv-replay-date-modal .tv-rd-b { display:inline-flex;align-items:center;justify-content:center;border-radius:6px;border:1px solid ${border};background:transparent;color:${fg};font-family:inherit;cursor:pointer;transition:background-color 60ms ease,border-color 60ms ease,transform 60ms ease; }
                        #tv-replay-date-modal .tv-rd-b:hover { background:${hoverBg}; }
                        #tv-replay-date-modal .tv-rd-b:active { background:${activeBg};transform:scale(0.97); }
                        #tv-replay-date-modal .tv-rd-pri { background:#2962ff;border-color:#2962ff;color:#fff;font-weight:700; }
                        #tv-replay-date-modal .tv-rd-pri:hover { background:#1e53e5;border-color:#1e53e5; }
                        #tv-replay-date-modal .tv-rd-ico { all:unset;box-sizing:border-box;width:28px;height:28px;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;color:${muted};cursor:pointer;transition:background-color 60ms ease,color 60ms ease,transform 60ms ease; }
                        #tv-replay-date-modal .tv-rd-ico:hover { background:${hoverBg};color:${fg}; }
                        #tv-replay-date-modal .tv-rd-ico:active { transform:scale(0.94); }
                    </style>
                    <div class="tv-rd-card">
                        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid ${border};">
                            <span style="font-weight:700;font-size:13.5px;">Jump to Date (IST)</span>
                            <button type="button" id="tv-rd-x" class="tv-rd-ico" aria-label="Close"><svg width="14" height="14" viewBox="0 0 17 17" fill="currentColor"><path d="m.58 1.42.82-.82 15 15-.82.82z"></path><path d="m.58 15.58 15-15 .82.82-15 15z"></path></svg></button>
                        </div>
                        ${savedCursorHtml}
                        <label style="display:block;font-size:11px;color:${muted};font-weight:600;margin-bottom:4px;">Date &amp; Time (IST)</label>
                        <input id="tv-rd-input" type="datetime-local" value="${defIso}" min="1970-01-01T00:00" style="width:100%;height:34px;padding:0 10px;border-radius:6px;border:1px solid ${border};background:${cardBg};color:${fg};font-size:12.5px;margin-bottom:10px;">
                        <div style="font-size:11px;color:${muted};font-weight:600;margin-bottom:5px;">Quick Historical Presets</div>
                        <div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:14px;">
                            ${presets.map(([lbl], idx) => `<button type="button" class="tv-rd-pre tv-rd-b" data-idx="${idx}" style="height:26px;padding:0 9px;background:${cardBg};font-size:11px;font-weight:600;">${lbl}</button>`).join('')}
                        </div>
                        <div style="display:flex;justify-content:flex-end;gap:8px;">
                            <button type="button" id="tv-rd-cancel" class="tv-rd-b" style="height:32px;padding:0 12px;font-size:12px;font-weight:600;">Cancel</button>
                            <button type="button" id="tv-rd-go" class="tv-rd-b tv-rd-pri" style="height:32px;padding:0 14px;font-size:12px;">Start Replay</button>
                        </div>
                    </div>
                `;
                document.body.appendChild(m);
                m.querySelector('#tv-rd-x').onclick = () => m.remove();
                m.querySelector('#tv-rd-cancel').onclick = () => m.remove();
                const resumeBtn = m.querySelector('#tv-rd-resume');
                if (resumeBtn) {
                    resumeBtn.onclick = async () => {
                        const acc = window.PaperTrading.getAccountById();
                        const hot = window.PaperTrading._ensureScopeHot(acc.id, window.PaperTrading.getActiveScope(acc.id));
                        m.remove();
                        await this._jumpToRequestedDate(hot.replayCursorSec);
                    };
                }
                m.querySelectorAll('.tv-rd-pre').forEach(b => {
                    b.onclick = async () => {
                        const item = presets[Number(b.getAttribute('data-idx'))];
                        const sec = typeof item[1] === 'number' ? item[1] : parseIstIsoToSec(item[1]);
                        m.remove();
                        await this._jumpToRequestedDate(sec);
                    };
                });
                m.querySelector('#tv-rd-go').onclick = async () => {
                    const raw = m.querySelector('#tv-rd-input').value;
                    if (!raw) return;
                    const sec = parseIstIsoToSec(raw);
                    if (!Number.isFinite(sec) || sec <= 0) return;
                    m.remove();
                    await this._jumpToRequestedDate(sec);
                };
            }
        });
    });
})(window);
