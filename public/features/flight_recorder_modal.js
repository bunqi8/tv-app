/**
 * Lazy-Loaded FlightRecorder Inspector Modal (features/flight_recorder_modal.js)
 */
(function (window) {
    'use strict';

    window.TVFlightRecorderRenderInspectorModal = function (fr) {
        if (!fr) return;
        const existing = document.getElementById('tv-fr-inspector-modal');
        if (existing) {
            existing.remove();
            return;
        }
        if (typeof window.__tvCloseOtherFloatingPopups === 'function') {
            window.__tvCloseOtherFloatingPopups('fr');
        }
        if (typeof window.__tvEnsureIframePopupOutsideClose === 'function') {
            window.__tvEnsureIframePopupOutsideClose();
        }

        const current = fr.takeSnapshot();
        const uptimeMinutes = Math.floor((Date.now() - fr.startTime) / 60000);

        if (!document.getElementById('tv-fr-ui-style') && document.head) {
            const s = document.createElement('style');
            s.id = 'tv-fr-ui-style';
            s.textContent = `
                #tv-fr-inspector-modal { --fr-bg:#ffffff; --fr-sub:#f8fafd; --fr-bd:#e0e3eb; --fr-bds:#d1d4dc; --fr-fg:#131722; --fr-mut:#6a6d78; --fr-acc:#2962ff; --fr-ok:#089981; --fr-err:#f23645;
                    position:fixed; bottom:38px; right:12px; width:340px; max-width:calc(100vw - 20px); max-height:calc(100vh - 64px); overflow-y:auto; z-index:100025;
                    background:var(--fr-bg); border:1px solid var(--fr-bd); border-radius:8px; box-shadow:0 8px 28px rgba(19,23,34,0.12); color:var(--fr-fg);
                    font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif; font-size:11.5px; color-scheme:light; }
                #tv-fr-inspector-modal[data-theme="dark"] { --fr-bg:#1e222d; --fr-sub:#181c27; --fr-bd:#2a2e39; --fr-bds:#363c4e; --fr-fg:#d1d4dc; --fr-mut:#868993; color-scheme:dark; }
                .fr-row { display:flex; justify-content:space-between; align-items:center; padding:6px 12px; border-bottom:1px solid var(--fr-bd); font-size:11px; }
                .fr-det summary { cursor:pointer; color:var(--fr-mut); font-size:10.5px; list-style:none; user-select:none; }
                .fr-det summary::-webkit-details-marker { display:none; }
                #tv-fr-inspector-modal button { transition:transform 0.08s ease, filter 0.12s ease, opacity 0.12s ease; }
                #tv-fr-inspector-modal button:hover { filter:brightness(0.95); }
                #tv-fr-inspector-modal button:active { transform:translateY(1px) scale(0.96); }
                @media (max-width:640px) { #tv-fr-inspector-modal { left:10px; right:10px; bottom:44px; width:auto; max-width:none; } }
            `;
            document.head.appendChild(s);
        }

        const isDark = Boolean((window.TVBottomDock && typeof window.TVBottomDock.getTheme === 'function' && window.TVBottomDock.getTheme().isDark) || document.documentElement.classList.contains('theme-dark'));
        const modal = document.createElement('div');
        modal.id = 'tv-fr-inspector-modal';
        modal.setAttribute('data-theme', isDark ? 'dark' : 'light');
        modal.onclick = (e) => { if (e) e.stopPropagation(); };

        const crash = fr._pendingCrashAutopsy;
        const crashHtml = crash ? `
            <div style="padding:8px 12px;background:rgba(217,119,6,0.08);border-bottom:1px solid var(--fr-bd);font-size:11px;">
                <div style="font-weight:600;color:#b45309;margin-bottom:4px;">Unclean exit (${crash.uptimeMinutes || 0}m · ${crash.finalSnapshot && crash.finalSnapshot.mem ? crash.finalSnapshot.mem.usedMB + ' MB' : 'N/A'})</div>
                <div style="display:flex;gap:6px;">
                    <button id="tv-fr-btn-view-crash" type="button" style="background:var(--fr-acc);color:#fff;border:none;border-radius:4px;padding:3px 8px;font-size:10.5px;font-weight:600;cursor:pointer;">Report</button>
                    <button id="tv-fr-btn-dismiss-crash" type="button" style="background:var(--fr-bg);color:var(--fr-mut);border:1px solid var(--fr-bds);border-radius:4px;padding:3px 8px;font-size:10.5px;cursor:pointer;">Dismiss</button>
                </div>
            </div>
        ` : '';

        modal.innerHTML = `
            <div style="padding:9px 12px;border-bottom:1px solid var(--fr-bd);display:flex;align-items:center;justify-content:space-between;">
                <div style="display:flex;align-items:center;gap:6px;font-weight:700;font-size:12.5px;">
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="var(--fr-acc)" stroke-width="1.7" aria-hidden="true"><path d="M1.5 8.5h2.7l1.7-4.5 2.6 8 1.8-3.5h4.2"/></svg>
                    <span>Diagnostics</span>
                </div>
                <button id="tv-fr-btn-close-inspector" type="button" style="background:none;border:none;color:var(--fr-mut);font-size:14px;cursor:pointer;padding:0 2px;">✕</button>
            </div>
            ${crashHtml}

            <div class="fr-row"><span style="color:var(--fr-mut);">Session Uptime</span><b>${Math.floor(uptimeMinutes / 60)}h ${uptimeMinutes % 60}m</b></div>
            <div class="fr-row"><span style="color:var(--fr-mut);">JS Memory</span><b>${current.mem ? `${current.mem.usedMB} / ${current.mem.limitMB} MB (${current.mem.pctOfLimit}%)` : 'N/A'}</b></div>
            <div class="fr-row"><span style="color:var(--fr-mut);">DOM Elements</span><b>${current.dom.total} (${current.dom.canvases} canvases)</b></div>
            <div class="fr-row"><span style="color:var(--fr-mut);">Chart Cache</span><b>${current.cache.keys} keys (~${current.cache.bars} bars)</b></div>
            <div class="fr-row"><span style="color:var(--fr-mut);">Exceptions</span><b style="color:${fr.errors.length > 0 ? 'var(--fr-err)' : 'var(--fr-ok)'};">${fr.errors.length} logged</b></div>

            <div style="padding:9px 12px;background:var(--fr-sub);display:flex;flex-direction:column;gap:8px;">
                <label style="display:flex;align-items:center;gap:7px;cursor:pointer;font-size:11px;color:var(--fr-mut);user-select:none;">
                    <input type="checkbox" id="tv-fr-cb-auto-dl" ${fr.settings.autoDownloadHourly ? 'checked' : ''} style="cursor:pointer;">
                    <span>Auto-download hourly log (.json)</span>
                </label>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <button id="tv-fr-btn-dl-now" type="button" style="flex:1;background:var(--fr-acc);color:#fff;border:none;border-radius:4px;padding:5px 10px;font-weight:600;font-size:11px;cursor:pointer;">Export Flight Log</button>
                    ${fr._bootState && fr._bootState.lastReport ? `<button id="tv-fr-btn-dl-slowboot" type="button" style="background:var(--fr-bg);color:var(--fr-fg);border:1px solid var(--fr-bds);border-radius:4px;padding:5px 8px;font-size:11px;cursor:pointer;">Slow-Boot Log</button>` : ''}
                </div>
                <details class="fr-det">
                    <summary>Tools ▾</summary>
                    <button id="tv-fr-btn-test-crash" type="button" style="margin-top:6px;width:100%;background:var(--fr-bg);color:var(--fr-mut);border:1px solid var(--fr-bds);border-radius:4px;padding:4px 8px;font-size:10.5px;cursor:pointer;">Preview Crash Autopsy Modal</button>
                </details>
            </div>
        `;

        document.body.appendChild(modal);

        document.getElementById('tv-fr-btn-close-inspector').onclick = () => fr.closeInspectorModal();
        const viewCrashBtn = document.getElementById('tv-fr-btn-view-crash');
        if (viewCrashBtn && crash) {
            viewCrashBtn.onclick = () => { modal.remove(); fr.showAutopsyModal(crash); };
        }
        const dismissCrashBtn = document.getElementById('tv-fr-btn-dismiss-crash');
        if (dismissCrashBtn) {
            dismissCrashBtn.onclick = () => {
                fr._pendingCrashAutopsy = null;
                try { localStorage.removeItem('tv_fr_last_crash_report'); } catch (_) {}
                const lbl = document.getElementById('tv-fr-hud-mini-label');
                if (lbl && lbl.textContent === 'Crash') { lbl.textContent = ''; lbl.style.display = 'none'; }
                fr.updateHUD(fr.takeSnapshot());
                modal.remove();
                fr.toggleInspectorModal();
            };
        }
        document.getElementById('tv-fr-cb-auto-dl').onchange = (e) => {
            fr.settings.autoDownloadHourly = e.target.checked;
            fr.saveSettings();
            fr.showToast(`Hourly auto-download ${fr.settings.autoDownloadHourly ? 'ENABLED' : 'DISABLED'}`);
        };
        document.getElementById('tv-fr-btn-dl-now').onclick = () => {
            fr.exportAndDownloadLog('manual');
        };
        const slowBootBtn = document.getElementById('tv-fr-btn-dl-slowboot');
        if (slowBootBtn) {
            slowBootBtn.onclick = () => fr.downloadSlowBootReport(fr._bootState.lastReport);
        }
        document.getElementById('tv-fr-btn-test-crash').onclick = () => {
            modal.remove();
            const mockSession = {
                sessionId: 'test_crash_session',
                startTime: Date.now() - 3600000 * 4,
                lastHeartbeatTime: Date.now(),
                uptimeSec: 14400
            };
            const autopsy = fr.generateAutopsyReport(mockSession, fr.timeline.length ? fr.timeline : [fr.takeSnapshot()], fr.errors);
            fr.showAutopsyModal(autopsy);
        };
        if (typeof fr._syncHudExpanded === 'function') fr._syncHudExpanded();
    };
})(window);
