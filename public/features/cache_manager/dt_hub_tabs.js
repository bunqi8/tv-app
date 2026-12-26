/* Lazy 2-Tab Hub injector for Dataset Timing & Session Filter modal.
 * Opens Saved Data in full-viewport mode (with Compact <-> Fullscreen toggle)
 * while preserving the compact 620px popup for Session Timing. */
(function (root) {
    'use strict';

    async function loadCacheDeps() {
        if (root.TVCacheManagerUI?.renderEmbedded && root.TVCacheHub && root.TVCacheManagerStyles && root.TVCacheDetailView && root.TVCacheInceptionAudit && root.TVCacheLayoutShell && root.TVCachePartitionsView && root.TVCacheVpsDrawer && root.TVCacheGapPlot) return;
        if (typeof root.TVLazyLoadFeature !== 'function') return;
        await Promise.all([
            root.TVLazyLoadFeature('features/tv_bar_cache/partition_plan.js?v=20261225pp4', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/tv_bar_cache/partition_store.js?v=20261225ps11', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/tv_bar_cache/hf_archive_client.js?v=20261225hfa5', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/tv_bar_cache/partition_sync.js?v=20261225psy12', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/tv_bar_cache/partition_diff.js?v=20261225pdiff2', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/tv_bar_cache/cache_hub.js?v=20261225ch10', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/catalog_filters.js?v=20261225ccf1', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/styles.js?v=20261226cms15', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/inception_audit.js?v=20261226cia2', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/layout_shell.js?v=20261227cls8', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/partitions_view.js?v=20261226cpv4', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/vps_drawer.js?v=20261226cvd2', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/visual_plot.js?v=20261226vp2', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/hf_merge_review.js?v=20261227hmr2', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/repair_queue_ui.js?v=20261227rq15', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/gap_plot.js?v=20261226cgp9', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/chunk_inspector.js?v=20261227cci17', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/sync_actions.js?v=20261226sa2', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/fresh_rebuild.js?v=20261226frb17', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/hf_controls.js?v=20261226hfc16', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/diff_review_ui.js?v=20261225cdru4', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/detail_view.js?v=20261226cmd20', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/ui.js?v=20261226cm41', { immediate: true }).catch(() => {}),
        ]);
    }

    function mount(modal, defaultTab = 'timing') {
        if (!modal) return;
        const timingPane = modal.querySelector('#dt-status-banner')?.parentElement;
        const card = timingPane?.parentElement || modal.querySelector('#dt-modal-card');
        const closeBtn = modal.querySelector('#dt-modal-close');
        if (!card || !closeBtn || !timingPane) return;
        const header = closeBtn.parentElement;
        const footer = modal.querySelector('#dt-btn-save')?.parentElement?.parentElement || null;

        let isFullscreen = true;
        let activeTab = defaultTab === 'cache' ? 'cache' : 'timing';

        let tabWrap = modal.querySelector('#dt-hub-tabs');
        let fsBtn = modal.querySelector('#dt-hub-fs-btn');
        if (!tabWrap) {
            card.id = 'dt-modal-card';
            if (header) { header.style.gap = '12px'; header.style.flexWrap = 'wrap'; header.style.flexShrink = '0'; }
            const sub = header?.querySelector('h3')?.nextElementSibling;
            if (sub && /Filter session hours/.test(sub.textContent || '')) {
                sub.textContent = 'Session hours, timezones & saved chart data';
            }
            const right = document.createElement('div');
            right.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;';
            tabWrap = document.createElement('div');
            tabWrap.id = 'dt-hub-tabs';
            tabWrap.style.cssText = 'display:inline-flex;background:#eef1f6;border-radius:8px;padding:3px;gap:2px;';
            tabWrap.innerHTML = [
                '<button type="button" id="dt-hub-tab-timing" style="padding:5px 11px;font-size:11.5px;font-weight:700;border:none;border-radius:6px;cursor:pointer;">Session Timing</button>',
                '<button type="button" id="dt-hub-tab-cache" style="padding:5px 11px;font-size:11.5px;font-weight:700;border:none;border-radius:6px;cursor:pointer;">Saved Data</button>',
            ].join('');
            fsBtn = document.createElement('button');
            fsBtn.type = 'button';
            fsBtn.id = 'dt-hub-fs-btn';
            fsBtn.style.cssText = 'padding:5px 10px;font-size:11px;font-weight:700;border:1px solid #cbd5e1;border-radius:7px;background:#fff;color:#334155;cursor:pointer;white-space:nowrap;';
            right.appendChild(tabWrap);
            right.appendChild(fsBtn);
            closeBtn.parentNode?.insertBefore(right, closeBtn);
            right.appendChild(closeBtn);
        }

        let cachePane = modal.querySelector('#dt-hub-cache-pane');
        if (!cachePane) {
            cachePane = document.createElement('div');
            cachePane.id = 'dt-hub-cache-pane';
            cachePane.style.cssText = 'display:none;flex-direction:column;flex:1 1 auto;min-height:0;overflow:hidden;background:#fff;color:#131722;--fr-bg:#ffffff;--fr-sub:#f8fafc;--fr-hov:#f1f5f9;--fr-bd:#e2e8f0;--fr-bds:#cbd5e1;--fr-fg:#0f172a;--fr-mut:#64748b;--fr-acc:#2563eb;--fr-ok:#059669;--fr-warn:#d97706;--fr-err:#dc2626;';
            timingPane.parentNode?.insertBefore(cachePane, timingPane);
        }

        const applySize = () => {
            const isC = activeTab === 'cache';
            const full = isC && isFullscreen;
            modal.style.padding = full ? '0' : '16px';
            card.style.boxSizing = 'border-box';
            if (full) {
                card.style.width = '100vw';
                card.style.maxWidth = '100vw';
                card.style.height = '100dvh';
                card.style.maxHeight = '100dvh';
                card.style.borderRadius = '0';
                card.style.border = 'none';
                cachePane.style.maxHeight = 'none';
            } else {
                card.style.width = isC ? 'min(1260px, calc(100vw - 24px))' : 'min(620px, calc(100vw - 24px))';
                card.style.maxWidth = 'calc(100vw - 24px)';
                card.style.height = isC ? 'min(860px, calc(100dvh - 32px))' : 'auto';
                card.style.maxHeight = 'calc(100dvh - 32px)';
                card.style.borderRadius = '14px';
                card.style.border = '1px solid #e2e8f0';
                cachePane.style.maxHeight = 'none';
            }
            if (fsBtn) {
                fsBtn.style.display = isC ? 'inline-flex' : 'none';
                fsBtn.textContent = isFullscreen ? '⤡ Compact' : '⤢ Fullscreen';
                fsBtn.title = isFullscreen ? 'Shrink to floating window' : 'Expand to full screen';
            }
        };

        const btnT = modal.querySelector('#dt-hub-tab-timing');
        const btnC = modal.querySelector('#dt-hub-tab-cache');
        const switchTo = async (tab) => {
            activeTab = tab === 'cache' ? 'cache' : 'timing';
            const isC = activeTab === 'cache';
            timingPane.style.display = isC ? 'none' : 'flex';
            cachePane.style.display = isC ? 'flex' : 'none';
            if (footer) footer.style.display = isC ? 'none' : 'flex';
            if (btnT) { btnT.style.background = isC ? 'transparent' : '#fff'; btnT.style.color = isC ? '#5d606b' : '#2962FF'; }
            if (btnC) { btnC.style.background = isC ? '#fff' : 'transparent'; btnC.style.color = isC ? '#2962FF' : '#5d606b'; }
            applySize();
            if (isC) {
                if (!root.TVCacheManagerUI?.renderEmbedded || !root.TVCacheHub || !root.TVCacheManagerStyles || !root.TVCacheDetailView || !root.TVCacheInceptionAudit || !root.TVCacheLayoutShell) {
                    cachePane.innerHTML = '<div style="padding:36px;text-align:center;color:#64748b;font-size:12px;">Loading Saved Data…</div>';
                    await loadCacheDeps();
                }
                root.TVCacheManagerUI?.renderEmbedded?.(cachePane);
            }
        };
        if (btnT) btnT.onclick = () => switchTo('timing');
        if (btnC) btnC.onclick = () => switchTo('cache');
        if (fsBtn) fsBtn.onclick = () => { isFullscreen = !isFullscreen; applySize(); };
        if (!closeBtn.dataset.cmDiffCleanup) {
            closeBtn.dataset.cmDiffCleanup = '1';
            closeBtn.addEventListener('click', () => root.TVCacheManagerUI?.clearDiffReview?.());
        }
        switchTo(activeTab);
    }

    const api = { mount };
    if (root) root.TVDtHubTabs = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
