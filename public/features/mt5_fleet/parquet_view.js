/**
 * MT5 Fleet Parquet & Offline History View (`window.TVMt5FleetParquetView`)
 * Dedicated Hugging Face archival engine, discovery namespaces, and 7-day DuckDB cache manager.
 */
(function initMt5FleetParquetView(global) {
    'use strict';

    function renderParquetHtml(ctx, theme) {
        const S = global.TVMt5FleetStyles;
        const { SVG, esc } = S;
        const hfAuthor = ctx.getActiveHfAuthor();
        const discoveryAuthors = (global.MT5ParquetIndex && typeof global.MT5ParquetIndex.getDiscoveryAuthors === 'function')
            ? global.MT5ParquetIndex.getDiscoveryAuthors()
            : [];
        const hfStatus = (global.MT5ParquetIndex && global.MT5ParquetIndex.bridgeStatus) || {};
        const statusColor = hfStatus.enabled === false ? theme.textMuted : (hfStatus.is_syncing ? theme.warning : theme.success);
        const statusLabel = hfStatus.enabled === false ? 'Archival Disabled' : (hfStatus.is_syncing ? 'Active Sync' : 'Archival Ready');
        const statusDesc = hfStatus.enabled === false
            ? 'Disabled for MT5 tickers to prevent storage growth (live MT5 bridge active)'
            : (hfStatus.is_syncing
                ? `${hfStatus.current_symbol || 'Symbol'} (${hfStatus.current_server || 'Server'}, ${hfStatus.current_chunk || 'chunk'})`
                : 'Fleet rotates across active symbols from inception');

        return `
            <div class="tv-fm-card">
                <div class="tv-fm-row">
                    <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                        <span style="color:${theme.primary};display:inline-flex;">${SVG.parquet}</span>
                        <strong style="font-size:12px;color:${theme.text};">Hugging Face Parquet Archival & DuckDB</strong>
                        <span class="tv-fm-chip" style="background:${theme.successSoft};color:${theme.success};border-color:${theme.successBorder};">0ms Offline Ready</span>
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <button id="mt5-btn-sync-current-symbol" type="button" class="tv-fm-btn tv-fm-btn-sm tv-fm-btn-soft" title="Prioritize active chart symbol for archival">${SVG.bolt}<span>Archive Chart Symbol</span></button>
                        <button id="mt5-btn-refresh-hf-status" type="button" class="tv-fm-btn tv-fm-btn-sm">${SVG.sync}<span>Refresh Status</span></button>
                    </div>
                </div>
                <div style="background:${theme.isDark ? 'rgba(0,0,0,0.24)' : 'rgba(15,23,42,0.04)'};border:1px solid ${theme.border};border-radius:7px;padding:8px 10px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:10.5px;">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <span style="width:7px;height:7px;border-radius:50%;background:${statusColor};display:inline-block;"></span>
                        <strong id="mt5-hf-status-tag" class="mt5-hf-status-tag" style="color:${statusColor};">${statusLabel}:</strong>
                        <span id="mt5-hf-status-desc" class="mt5-hf-status-desc" style="color:${theme.text};">${esc(statusDesc)}</span>
                    </div>
                    <div style="display:flex;align-items:center;gap:10px;color:${theme.textMuted};flex-wrap:wrap;font-variant-numeric:tabular-nums;">
                        <span>Queue <strong id="mt5-hf-queue-count" class="mt5-hf-queue-count" style="color:${theme.text};">${hfStatus.completed_symbols || 0}/${hfStatus.total_symbols || 0}</strong></span>
                        <span>Chunks <strong id="mt5-hf-chunks-count" class="mt5-hf-chunks-count" style="color:${theme.text};">${hfStatus.completed_chunks || 0}</strong></span>
                        <span>Uploaded <strong id="mt5-hf-uploaded-mb" class="mt5-hf-uploaded-mb" style="color:${theme.text};">${((hfStatus.total_bytes_uploaded || 0) / (1024 * 1024)).toFixed(1)} MB</strong></span>
                        <span style="color:${theme.success};font-weight:700;">0 MB VPS Retention</span>
                    </div>
                </div>
            </div>

            <div class="tv-fm-card">
                <div class="tv-fm-row">
                    <div>
                        <strong style="font-size:11.5px;color:${theme.text};">Data Discovery Namespaces</strong>
                        <div style="font-size:10px;color:${theme.textMuted};margin-top:2px;">Add Hugging Face usernames/orgs to discover public Parquet datasets.</div>
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;flex:1 1 240px;max-width:340px;">
                        <input type="text" id="mt5-in-discovery-username" class="tv-fm-input" placeholder="HF username (e.g. trader-data)" />
                        <button id="mt5-btn-add-discovery-username" type="button" class="tv-fm-btn tv-fm-btn-primary">${SVG.plus}<span>Add</span></button>
                    </div>
                </div>
                <div id="mt5-discovery-authors-list" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <span class="tv-fm-chip" style="background:${theme.primarySoft};color:${theme.primary};border-color:${theme.primaryBorder};font-family:monospace;">${esc(hfAuthor)} (Primary)</span>
                    ${discoveryAuthors.map(author => `
                        <span class="tv-fm-chip" style="font-family:monospace;">
                            <span>${esc(author)}</span>
                            <button type="button" class="mt5-btn-remove-discovery-author" data-author="${esc(author)}" style="background:transparent;border:none;color:${theme.error};cursor:pointer;padding:0 2px;font-weight:700;" title="Remove namespace">✕</button>
                        </span>
                    `).join('')}
                    ${discoveryAuthors.length === 0 ? `<span style="font-size:10px;color:${theme.textMuted};">No secondary namespaces added.</span>` : ''}
                </div>
            </div>

            <div class="tv-fm-card">
                <div class="tv-fm-row">
                    <div>
                        <strong style="font-size:11.5px;color:${theme.text};">Publisher Write Token (VPS -> Hugging Face)</strong>
                        <div style="font-size:10px;color:${theme.textMuted};margin-top:2px;">Active repo prefix: <code>${esc(hfAuthor)}/MT5_{Server}_{Ticker}</code></div>
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;flex:1 1 240px;max-width:340px;">
                        <input type="password" id="mt5-in-hf-write-token" autocomplete="new-password" class="tv-fm-input" style="font-family:monospace;" placeholder="Paste HF write token (hf_...)" />
                        <button id="mt5-btn-save-hf-token" type="button" class="tv-fm-btn tv-fm-btn-primary">Save Token</button>
                    </div>
                </div>
            </div>

            <div class="tv-fm-card">
                <div class="tv-fm-row">
                    <div>
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                            <strong style="font-size:11.5px;color:${theme.text};">Browser Parquet Cache & 7-Day LRU Purge</strong>
                            <span class="tv-fm-chip" style="background:${theme.successSoft};color:${theme.success};border-color:${theme.successBorder};">Auto-Purge Active</span>
                        </div>
                        <div style="font-size:10px;color:${theme.textMuted};margin-top:2px;">Cached ticker datasets unopened for 7+ days expire automatically to keep browser memory light.</div>
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <button id="mt5-btn-clean-expired-parquet" type="button" class="tv-fm-btn tv-fm-btn-sm tv-fm-btn-success">Purge &gt;7d</button>
                        <button id="mt5-btn-clear-all-parquet" type="button" class="tv-fm-btn tv-fm-btn-sm tv-fm-btn-danger">${SVG.trash}<span>Clear All</span></button>
                    </div>
                </div>
                <div id="mt5-parquet-storage-status" style="background:${theme.isDark ? 'rgba(0,0,0,0.2)' : 'rgba(15,23,42,0.04)'};border:1px solid ${theme.border};border-radius:7px;padding:7px 10px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:10.5px;">
                    <span id="mt5-parquet-storage-text" style="color:${theme.text};font-weight:600;">Calculating IndexedDB Parquet cache size…</span>
                    <span style="color:${theme.success};font-weight:600;">Self-Healing LRU Enabled</span>
                </div>
            </div>
        `;
    }

    global.TVMt5FleetParquetView = { renderParquetHtml };
})(typeof window !== 'undefined' ? window : globalThis);
