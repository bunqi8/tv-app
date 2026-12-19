/**
 * MT5 Fleet Accounts View (`window.TVMt5FleetAccountsView`)
 * Modern card grid, KPI strip, search/filter pills, Async Bridge & Algo telemetry, and Multi-Copy selection.
 */
(function initMt5FleetAccountsView(global) {
    'use strict';

    function dedupeAccounts(accounts, activeAcc, vault, mt5Api) {
        const map = new Map();
        (accounts || []).forEach(acc => {
            const key = `${String(acc.login || '').trim()}::${String(acc.server || '').trim().toLowerCase()}`;
            if (!map.has(key)) map.set(key, []);
            map.get(key).push(acc);
        });

        return Array.from(map.values()).map((instances) => {
            const conn = instances.filter(i => i.is_connected);
            const withBal = instances.filter(i => Number(i.balance || 0) > 0);
            const activeInst = activeAcc ? instances.find(i => i.id === activeAcc.id) : null;
            const primary = activeInst || conn.find(i => Number(i.balance || 0) > 0) || withBal[0] || conn[0] || instances[0];

            const bestBal = Math.max(...instances.map(i => Number(i.balance || 0)));
            const bestEq = Math.max(...instances.map(i => Number(i.equity || 0)));
            const anyConn = instances.some(i => i.is_connected);
            const bestAsync = instances.map(i => i.async_bridge).find(ab => ab && (ab.ready || ab.attached)) || primary.async_bridge || null;

            const tLogin = String(primary.login).trim();
            const isMatch = (s1, s2) => mt5Api?.isServerMatch ? mt5Api.isServerMatch(s1, s2) : String(s1 || '').trim().toLowerCase() === String(s2 || '').trim().toLowerCase();
            const vaultEntry = (vault || []).find(v => String(v.login).trim() === tLogin && isMatch(v.server, primary.server));

            if (anyConn && vaultEntry && vaultEntry.verification_failed) {
                vaultEntry.verification_failed = false;
                vaultEntry.last_error = null;
                vaultEntry.is_verified = true;
                try { localStorage.setItem('mt5_client_vault', JSON.stringify(vault)); } catch (_) {}
            }

            const hasLocalVault = Boolean(vaultEntry && vaultEntry.password);
            const isRejected = !anyConn && (Boolean(vaultEntry && vaultEntry.verification_failed) || Boolean(primary.is_verification_failed));
            const isStaged = Boolean(vaultEntry && (vaultEntry.staged_offline || vaultEntry.is_verified === false) && !isRejected);
            const hasDpapi = Boolean(primary.has_dpapi || primary.auth_mode === 'dpapi_vaulted' || instances.some(i => i.has_dpapi || i.auth_mode === 'dpapi_vaulted'));
            const hasNative = Boolean(primary.has_native_vault || primary.auth_mode === 'mt5_native_vault' || instances.some(i => i.has_native_vault || i.auth_mode === 'mt5_native_vault'));
            const hasBridgeVault = Boolean(hasDpapi || (hasNative && anyConn));

            let vaultMode = 'session_only', vaultText = 'Session Only';
            if (isRejected) { vaultMode = 'local_rejected'; vaultText = 'Pwd Rejected'; }
            else if (hasLocalVault && hasBridgeVault) { vaultMode = isStaged ? 'dual_vaulted_staged' : 'dual_vaulted'; vaultText = isStaged ? 'Dual (Staged)' : 'Dual Vaulted'; }
            else if (!hasLocalVault && hasDpapi) { vaultMode = 'bridge_secured'; vaultText = 'Bridge DPAPI'; }
            else if (!hasLocalVault && hasNative && anyConn) { vaultMode = 'mt5_native_vault'; vaultText = 'MT5 Saved'; }
            else if (hasLocalVault && !hasBridgeVault) { vaultMode = isStaged ? 'local_staged_offline' : 'local_vaulted'; vaultText = isStaged ? 'Staged Offline' : 'Local Vaulted'; }
            else if (!anyConn && !hasLocalVault && !hasDpapi) { vaultMode = 'awaiting_credentials'; vaultText = 'Needs Password'; }

            return {
                ...primary,
                _instances: instances,
                _vaultEntry: vaultEntry,
                async_bridge: bestAsync,
                balance: bestBal > 0 ? bestBal : primary.balance,
                equity: bestEq > 0 ? bestEq : primary.equity,
                is_connected: anyConn,
                is_verified: anyConn,
                is_verification_failed: isRejected,
                last_error: isRejected ? (vaultEntry?.last_error || primary.last_error || 'Broker rejected credentials') : primary.last_error,
                has_local_vault: hasLocalVault,
                has_bridge_vault: hasBridgeVault,
                has_password: Boolean(hasLocalVault || hasBridgeVault),
                vault_mode: vaultMode,
                vault_label: vaultText,
            };
        });
    }

    function fmtMoney(v) {
        return `$${Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }

    function renderVaultChip(acc, theme, SVG, esc) {
        const m = acc.vault_mode;
        const verSuffix = (acc.is_verified && (m === 'dual_vaulted' || m === 'bridge_secured' || m === 'local_vaulted' || m === 'mt5_native_vault')) ? ' ✓' : '';
        if (m === 'local_rejected' || m === 'awaiting_credentials') {
            const isRej = m === 'local_rejected';
            const bg = isRej ? theme.errorSoft : theme.warningSoft;
            const col = isRej ? theme.error : theme.warning;
            const brd = isRej ? theme.errorBorder : theme.warningBorder;
            return `<span class="tv-fm-chip" style="background:${bg};color:${col};border-color:${brd};" title="${esc(acc.last_error || acc.vault_label)}">${isRej ? SVG.close : SVG.key}<span>${esc(acc.vault_label)}</span></span>`;
        }
        return `<span style="color:${m === 'dual_vaulted' ? theme.success : theme.textMuted};font-weight:600;display:inline-flex;align-items:center;gap:3px;" title="${esc(acc.last_error || acc.vault_label)}">${SVG.shield}<span>${esc(acc.vault_label)}${verSuffix}</span></span>`;
    }

    function renderAccountsHtml(ctx, theme, accounts, activeAcc) {
        const S = global.TVMt5FleetStyles;
        const { SVG, esc } = S;
        const api = global.MT5API;
        const vault = api ? api.getClientVault() : [];
        const allEndpoints = api ? api.getEndpoints() : [];
        const deduped = dedupeAccounts(accounts, activeAcc, vault, api);

        const totalBal = deduped.reduce((s, a) => s + (Number(a.balance) || 0), 0);
        const totalEq = deduped.reduce((s, a) => s + (Number(a.equity) || 0), 0);
        const totalPnl = totalEq - totalBal;
        const connCnt = deduped.filter(a => a.is_connected && !(api && api.isAccountPaused(a.id))).length;
        const algoOnCnt = deduped.filter(a => a.is_connected && a.trade_allowed).length;
        const asyncReadyCnt = deduped.filter(a => a.async_bridge && a.async_bridge.ready).length;
        const selectedCount = deduped.filter(a => api && api.multiAccountSelection.has(a.id) && !api.isAccountPaused(a.id)).length;
        const copyLinksCount = (api && typeof api.getAllCopierLinks === 'function') ? api.getAllCopierLinks().length : 0;

        const q = String(ctx.fleetSearchQuery || '').trim().toLowerCase();
        const flt = String(ctx.fleetFilter || 'all');

        const isIssueAcc = (a) => Boolean((api && api.isAccountPaused(a.id)) || !a.is_connected || a.is_verification_failed || !a.has_password || (a.is_connected && !a.trade_allowed));
        const filtered = deduped.filter(a => {
            if (flt === 'online' && !a.is_connected) return false;
            if (flt === 'copy' && !(api && api.multiAccountSelection.has(a.id))) return false;
            if (flt === 'issues' && !isIssueAcc(a)) return false;
            if (!q) return true;
            const ep = api?.getEndpointForAccount(a.id);
            return `${a.nickname || ''} ${a.login || ''} ${a.server || ''} ${ep?.name || a.endpointName || ''}`.toLowerCase().includes(q);
        });

        const cardsHtml = filtered.map(acc => {
            const isActive = Boolean(activeAcc && String(activeAcc.id) === String(acc.id));
            const isPaused = Boolean(api && api.isAccountPaused(acc.id));
            const isChecked = Boolean(api && api.multiAccountSelection.has(acc.id) && !isPaused);
            const activeInstances = acc._instances || [];
            const activeEpIds = new Set(activeInstances.map(i => i.endpointId));
            const vEntry = acc._vaultEntry;
            const combinedEpIds = Array.from(new Set([
                ...activeEpIds,
                ...((vEntry && Array.isArray(vEntry.targetEndpoints) && vEntry.targetEndpoints.length > 0) ? vEntry.targetEndpoints : (vEntry && vEntry.endpointId ? [vEntry.endpointId] : [])),
                ...(acc.endpointId ? [acc.endpointId] : [])
            ].filter(Boolean)));

            const routedEp = api?.getEndpointForAccount(acc.id) || allEndpoints.find(e => e.id === acc.endpointId) || { id: acc.endpointId, name: acc.endpointName || 'Bridge', status: 'offline' };
            const epStatus = routedEp.status || 'offline';
            const isDnsPending = epStatus === 'offline' && routedEp._offlineReason === 'tunnel_dns_nxdomain';

            let accentCol = theme.warning;
            if (isActive) accentCol = theme.primary;
            else if (isPaused) accentCol = theme.textMuted;
            else if (acc.is_verification_failed) accentCol = theme.error;
            else if (acc.is_connected && epStatus === 'online') accentCol = theme.success;

            const accHealth = global.TVConnectionHealth?.evaluateMt5Health?.(api, acc) || null;
            const statusDotCol = accHealth ? accHealth.color : (isPaused ? theme.textMuted : (acc.is_connected ? theme.success : (acc.is_verification_failed ? theme.error : theme.warning)));
            const statusDotText = accHealth ? `${accHealth.label} — ${accHealth.tooltip}` : (isPaused ? 'Paused' : (acc.is_connected ? 'Live' : (acc.is_verification_failed ? 'Rejected' : (isDnsPending ? 'Tunnel DNS' : 'Standby'))));

            // Quiet minimal bridge route chip
            const routePills = combinedEpIds.map(epId => {
                const ep = allEndpoints.find(e => e.id === epId);
                if (!ep) return '';
                const isRouted = routedEp && routedEp.id === ep.id;
                const on = ep.status === 'online' && activeEpIds.has(ep.id);
                const dns = ep.status === 'offline' && ep._offlineReason === 'tunnel_dns_nxdomain';
                const dotCol = on ? theme.success : (dns ? theme.warning : (ep.status === 'online' ? theme.primary : theme.error));
                const stateTxt = on ? (ep.ping ? `${ep.ping}ms` : 'Online') : (dns ? 'DNS' : (ep.status === 'online' ? 'Standby' : 'Offline'));
                return `<span class="tv-fm-chip" style="background:transparent;" title="${esc(ep.name)} · ${isRouted ? 'Primary Execution Route' : 'Authorized Bridge'} (${stateTxt})"><span style="width:5.5px;height:5.5px;border-radius:50%;background:${dotCol};display:inline-block;"></span><span style="color:${theme.text};">${esc(ep.name)}</span><span>· ${stateTxt}</span></span>`;
            }).filter(Boolean).join('');

            const ab = acc.async_bridge;
            const asyncChip = (acc.is_connected && ab && ab.attached)
                ? `<span style="color:${ab.ready ? '#8b5cf6' : theme.warning};font-weight:600;display:inline-flex;align-items:center;gap:3px;" title="MQL5 Async Order Bridge (${esc(ab.version || 'EX5')})">${SVG.cpu}<span>Async ${esc(ab.version || 'EX5')}${ab.ready ? '' : ' (Warmup)'}</span></span>`
                : '';

            const algoChip = acc.is_connected
                ? `<button type="button" class="mt5-btn-toggle-algo tv-fm-btn tv-fm-btn-sm ${acc.trade_allowed ? 'tv-fm-btn-success' : ''}" data-id="${esc(acc.id)}" data-enabled="${acc.trade_allowed ? '1' : '0'}" title="${acc.trade_allowed ? 'AutoTrading ON — click to disable in MT5' : 'AutoTrading OFF — click to enable execution & SL/TP drag in MT5'}"><span style="width:6px;height:6px;border-radius:50%;background:${acc.trade_allowed ? theme.success : theme.textMuted};display:inline-block;"></span><span>${acc.trade_allowed ? 'Algo ON' : 'Algo OFF'}</span></button>`
                : '';

            const multiHostChip = activeInstances.length > 1
                ? `<span class="tv-fm-chip" style="color:${theme.primary};" title="Multi-Bridge routing across ${activeInstances.length} servers">${SVG.shield}<span>HA ×${activeInstances.length}</span></span>`
                : '';

            const pnl = Number(acc.equity || 0) - Number(acc.balance || 0);
            const openCnt = Array.isArray(acc.positions) ? acc.positions.length : 0;

            return `
                <div class="mt5-account-card tv-fm-card ${isActive ? 'is-feed' : ''}" data-id="${esc(acc.id)}" data-login="${esc(acc.login)}" style="opacity:${isPaused ? '0.78' : '1'};">
                    <span class="tv-fm-accent" style="background:${accentCol};"></span>
                    <div class="tv-fm-row">
                        <div class="tv-fm-acc-main">
                            <input type="checkbox" class="mt5-check-multi" data-id="${esc(acc.id)}" data-login="${esc(acc.login)}" ${isChecked ? 'checked' : ''} ${isPaused ? 'disabled' : ''} title="${isPaused ? 'Account paused' : 'Select for Multi-Account Copy'}" style="cursor:${isPaused ? 'not-allowed' : 'pointer'};width:14px;height:14px;accent-color:${theme.primary};flex-shrink:0;margin:3px 0 0 0;" />
                            <div style="min-width:0;flex:1;">
                                <div class="tv-fm-acc-title">
                                    <span class="mt5-card-status-dot" data-id="${esc(acc.id)}" data-login="${esc(acc.login)}" title="${statusDotText}" style="display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;"><span style="width:7px;height:7px;border-radius:50%;background:${statusDotCol};display:inline-block;"></span></span>
                                    <span class="mt5-link-details" data-id="${esc(acc.id)}" data-login="${esc(acc.login)}" style="cursor:pointer;font-weight:700;font-size:13px;color:${theme.text};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="Open Account Details">${esc(acc.nickname || `MT5 #${acc.login}`)}</span>
                                    ${accHealth ? `<span class="tv-fm-chip" title="${esc(accHealth.tooltip)}" style="background:${accHealth.state === 'online' ? theme.successSoft : (accHealth.state === 'degraded' ? theme.warningSoft : (accHealth.state === 'paused' ? 'transparent' : (theme.errorSoft || theme.warningSoft)))};color:${accHealth.color};border-color:${accHealth.color}55;">${esc(accHealth.label)}</span>` : ''}
                                    ${isActive ? `<span class="tv-fm-chip" style="background:${theme.primarySoft};color:${theme.primary};border-color:${theme.primaryBorder};">ON CHART</span>` : ''}
                                    ${isPaused ? `<span class="tv-fm-chip" style="background:${theme.warningSoft};color:${theme.warning};border-color:${theme.warningBorder};">PAUSED</span>` : ''}
                                    ${multiHostChip}
                                </div>
                                <div class="tv-fm-acc-sub">
                                    <span style="font-family:monospace;">#${esc(acc.login)} · ${esc(acc.server)}</span>
                                    <span style="opacity:0.4;">·</span>
                                    ${renderVaultChip(acc, theme, SVG, esc)}
                                    ${asyncChip ? `<span style="opacity:0.4;">·</span>${asyncChip}` : ''}
                                </div>
                            </div>
                        </div>
                        <div class="tv-fm-acc-actions">
                            ${!isActive ? `<button type="button" class="mt5-btn-set-active tv-fm-btn tv-fm-btn-sm tv-fm-btn-primary" data-id="${esc(acc.id)}" title="Switch live chart feed to this account (0ms)">${SVG.bolt}<span>Feed</span></button>` : ''}
                            ${algoChip}
                            <button type="button" class="mt5-btn-config-bridges tv-fm-btn tv-fm-btn-sm" data-login="${esc(acc.login)}" data-server="${esc(acc.server)}" data-id="${esc(acc.id)}" title="Authorized bridge routing">${SVG.link}<span>Bridges (${combinedEpIds.length})</span></button>
                            ${isPaused
                                ? `<button type="button" class="mt5-btn-resume-acc tv-fm-btn tv-fm-btn-sm tv-fm-btn-success" data-id="${esc(acc.id)}">${SVG.play}<span>Resume</span></button>`
                                : `<button type="button" class="mt5-btn-pause-acc tv-fm-btn tv-fm-btn-sm tv-fm-btn-warn" data-id="${esc(acc.id)}">${SVG.pause}<span>Pause</span></button>`
                            }
                            <button type="button" class="mt5-btn-view-details tv-fm-btn tv-fm-btn-sm" data-id="${esc(acc.id)}" title="Inspect symbols, open positions & history">${SVG.details}<span>Details</span></button>
                            <button type="button" class="mt5-btn-delete-acc tv-fm-btn tv-fm-btn-sm tv-fm-btn-danger" data-id="${esc(acc.id)}" title="Wipe & remove account">${SVG.trash}</button>
                        </div>
                    </div>
                    <div class="tv-fm-stats">
                        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                            <span style="color:${theme.textMuted};">Bal <strong class="mt5-card-bal" data-id="${esc(acc.id)}" data-login="${esc(acc.login)}" style="color:${theme.text};">${fmtMoney(acc.balance)}</strong></span>
                            <span style="color:${theme.textMuted};">Eq <strong class="mt5-card-eq" data-id="${esc(acc.id)}" data-login="${esc(acc.login)}" style="color:${pnl >= 0 ? theme.success : theme.error};">${fmtMoney(acc.equity)}</strong></span>
                            <span class="mt5-card-pnl" data-id="${esc(acc.id)}" data-login="${esc(acc.login)}" style="color:${pnl >= 0 ? theme.success : theme.error};font-weight:700;">${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}</span>
                            ${openCnt > 0 ? `<span class="tv-fm-chip">${openCnt} Open</span>` : ''}
                        </div>
                        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                            ${routePills || `<span class="tv-fm-chip">${esc(acc.endpointName || 'Bridge')}</span>`}
                        </div>
                    </div>
                </div>
            `;
        }).join('');

        const filterPill = (key, lbl, cnt = null) => {
            const on = flt === key;
            return `<button type="button" class="tv-fm-acc-filter tv-fm-filter-chip ${on ? 'is-active' : ''}" data-filter="${key}">${lbl}${cnt != null ? ` (${cnt})` : ''}</button>`;
        };
        const issuesCnt = deduped.filter(isIssueAcc).length;

        return `
            <div class="tv-fm-kpi-grid">
                <div class="tv-fm-kpi">
                    <span class="tv-fm-kpi-lbl">Fleet Balance</span>
                    <span id="mt5-fleet-total-bal" class="tv-fm-kpi-val" style="color:${theme.text};">${fmtMoney(totalBal)}</span>
                </div>
                <div class="tv-fm-kpi">
                    <span class="tv-fm-kpi-lbl">Fleet Equity & P&L</span>
                    <span class="tv-fm-kpi-val" style="color:${totalEq >= totalBal ? theme.success : theme.error};">
                        <span id="mt5-fleet-total-eq">${fmtMoney(totalEq)}</span>
                        <span id="mt5-fleet-total-pnl-wrap" style="font-size:11px;margin-left:4px;${Math.abs(totalPnl) >= 0.01 ? '' : 'display:none;'}"><span id="mt5-fleet-total-pnl" style="color:${totalPnl >= 0 ? theme.success : theme.error};">${totalPnl >= 0 ? '+' : ''}$${totalPnl.toFixed(2)}</span></span>
                    </span>
                </div>
                <div class="tv-fm-kpi">
                    <span class="tv-fm-kpi-lbl">Execution Engines</span>
                    <span class="tv-fm-kpi-val" style="color:${connCnt > 0 ? theme.success : theme.warning};font-size:12.5px;">${connCnt}/${deduped.length} Live · ${asyncReadyCnt} Async EX5</span>
                </div>
                <div class="tv-fm-kpi">
                    <span class="tv-fm-kpi-lbl">Algo & Multi-Copy</span>
                    <span class="tv-fm-kpi-val" style="color:${theme.text};font-size:12.5px;">${algoOnCnt} Algo · ${selectedCount} Copy${copyLinksCount > 0 ? ` · ${copyLinksCount} Links` : ''}</span>
                </div>
            </div>

            <div class="tv-fm-toolbar">
                <div style="display:flex;align-items:center;gap:7px;flex:1 1 320px;flex-wrap:wrap;min-width:0;">
                    <div class="tv-fm-search-wrap">
                        ${SVG.search}
                        <input id="tv-fm-acc-search" class="tv-fm-input" type="search" value="${esc(ctx.fleetSearchQuery || '')}" placeholder="Filter accounts, #login, server…" style="padding-left:28px;" />
                    </div>
                    <div class="tv-fm-filter-bar">
                        ${filterPill('all', 'All', deduped.length)}
                        ${filterPill('online', 'Live', connCnt)}
                        ${filterPill('copy', 'Copy', selectedCount)}
                        ${issuesCnt > 0 ? filterPill('issues', 'Alerts', issuesCnt) : ''}
                    </div>
                </div>
                <div class="tv-fm-action-bar">
                    <button id="mt5-btn-fleet-sync" type="button" class="tv-fm-btn" title="Run Gist auto-discovery, DoH tunnel check, and sync all bridges">${SVG.sync}<span>Sync Fleet</span></button>
                    <button id="mt5-btn-toggle-select-all" type="button" class="tv-fm-btn ${selectedCount > 0 ? 'tv-fm-btn-soft' : ''}" title="Select / clear all active accounts for trade copying">${SVG.check}<span>Copy (${selectedCount})</span></button>
                    <button id="mt5-btn-add-account-view" type="button" class="tv-fm-btn tv-fm-btn-primary">${SVG.plus}<span>Add Account</span></button>
                </div>
            </div>

            ${accounts.length === 0 ? `
                <div style="text-align:center;padding:28px 16px;background:${theme.cardBg};border:1px dashed ${theme.border};border-radius:9px;">
                    <div style="color:${theme.primary};margin-bottom:6px;">${SVG.accounts}</div>
                    <div style="font-weight:700;font-size:13px;color:${theme.text};">No MT5 Accounts Configured</div>
                    <div style="font-size:11px;color:${theme.textMuted};margin-top:3px;">Click <strong>Add Account</strong> above to provision an isolated MT5 terminal on your bridge.</div>
                </div>
            ` : (filtered.length === 0 ? `
                <div style="text-align:center;padding:22px 16px;background:${theme.cardBg};border:1px solid ${theme.border};border-radius:9px;font-size:11.5px;color:${theme.textMuted};">
                    No accounts match your current search/filter.
                </div>
            ` : `<div style="display:flex;flex-direction:column;gap:7px;">${cardsHtml}</div>`)}
        `;
    }

    global.TVMt5FleetAccountsView = { renderAccountsHtml, dedupeAccounts };
})(typeof window !== 'undefined' ? window : globalThis);
