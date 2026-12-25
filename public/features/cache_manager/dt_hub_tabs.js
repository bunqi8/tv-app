/* Lazy 2-Tab Hub injector for Dataset Timing & Session Filter modal.
 * Keeps public/dataset_timing.js (<head>) tiny while unifying Session Timing
 * and Bar Cache & Partitions inside the single toolbar button modal. */
(function (root) {
    'use strict';

    async function loadCacheDeps() {
        if (root.TVCacheManagerUI?.renderEmbedded && root.TVCacheHub && root.TVCacheManagerStyles && root.TVCacheDetailView) return;
        if (typeof root.TVLazyLoadFeature !== 'function') return;
        await Promise.all([
            root.TVLazyLoadFeature('features/tv_bar_cache/partition_plan.js?v=20261225pp4', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/tv_bar_cache/partition_store.js?v=20261225ps10', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/tv_bar_cache/hf_archive_client.js?v=20261225hfa5', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/tv_bar_cache/partition_sync.js?v=20261225psy12', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/tv_bar_cache/partition_diff.js?v=20261225pdiff2', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/tv_bar_cache/cache_hub.js?v=20261225ch10', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/catalog_filters.js?v=20261225ccf1', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/styles.js?v=20261225cms11', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/chunk_inspector.js?v=20261225cci4', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/fresh_rebuild.js?v=20261225frb2', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/hf_controls.js?v=20261225hfc10', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/diff_review_ui.js?v=20261225cdru4', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/detail_view.js?v=20261225cmd14', { immediate: true }).catch(() => {}),
            root.TVLazyLoadFeature('features/cache_manager/ui.js?v=20261225cm28', { immediate: true }).catch(() => {}),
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

        let tabWrap = modal.querySelector('#dt-hub-tabs');
        if (!tabWrap) {
            card.id = 'dt-modal-card';
            if (header) { header.style.gap = '12px'; header.style.flexWrap = 'wrap'; }
            const sub = header?.querySelector('h3')?.nextElementSibling;
            if (sub && /Filter session hours/.test(sub.textContent || '')) {
                sub.textContent = 'Session hours, timezones & saved chart data';
            }
            const right = document.createElement('div');
            right.style.cssText = 'display:flex;align-items:center;gap:8px;';
            tabWrap = document.createElement('div');
            tabWrap.id = 'dt-hub-tabs';
            tabWrap.style.cssText = 'display:inline-flex;background:#eef1f6;border-radius:8px;padding:3px;gap:2px;';
            tabWrap.innerHTML = [
                '<button type="button" id="dt-hub-tab-timing" style="padding:5px 11px;font-size:11.5px;font-weight:700;border:none;border-radius:6px;cursor:pointer;">Session Timing</button>',
                '<button type="button" id="dt-hub-tab-cache" style="padding:5px 11px;font-size:11.5px;font-weight:700;border:none;border-radius:6px;cursor:pointer;">Saved Data</button>',
            ].join('');
            right.appendChild(tabWrap);
            closeBtn.parentNode?.insertBefore(right, closeBtn);
            right.appendChild(closeBtn);
        }

        let cachePane = modal.querySelector('#dt-hub-cache-pane');
        if (!cachePane) {
            cachePane = document.createElement('div');
            cachePane.id = 'dt-hub-cache-pane';
            cachePane.style.cssText = 'display:none;flex-direction:column;flex:1 1 auto;min-height:500px;max-height:78vh;overflow:hidden;background:#fff;color:#131722;--fr-bg:#ffffff;--fr-sub:#f8fafc;--fr-hov:#f1f5f9;--fr-bd:#e2e8f0;--fr-bds:#cbd5e1;--fr-fg:#0f172a;--fr-mut:#64748b;--fr-acc:#2563eb;--fr-ok:#059669;--fr-warn:#d97706;--fr-err:#dc2626;';
            timingPane.parentNode?.insertBefore(cachePane, timingPane);
        }

        const btnT = modal.querySelector('#dt-hub-tab-timing');
        const btnC = modal.querySelector('#dt-hub-tab-cache');
        const switchTo = async (tab) => {
            const isC = tab === 'cache';
            card.style.boxSizing = 'border-box';
            card.style.maxWidth = 'calc(100vw - 24px)';
            card.style.width = isC ? 'min(1160px, calc(100vw - 24px))' : 'min(620px, calc(100vw - 24px))';
            timingPane.style.display = isC ? 'none' : 'flex';
            cachePane.style.display = isC ? 'flex' : 'none';
            if (footer) footer.style.display = isC ? 'none' : 'flex';
            if (btnT) { btnT.style.background = isC ? 'transparent' : '#fff'; btnT.style.color = isC ? '#5d606b' : '#2962FF'; }
            if (btnC) { btnC.style.background = isC ? '#fff' : 'transparent'; btnC.style.color = isC ? '#2962FF' : '#5d606b'; }
            if (isC) {
                if (!root.TVCacheManagerUI?.renderEmbedded || !root.TVCacheHub || !root.TVCacheManagerStyles || !root.TVCacheDetailView) {
                    cachePane.innerHTML = '<div style="padding:36px;text-align:center;color:#64748b;font-size:12px;">Loading Saved Data…</div>';
                    await loadCacheDeps();
                }
                root.TVCacheManagerUI?.renderEmbedded?.(cachePane);
            }
        };
        if (btnT) btnT.onclick = () => switchTo('timing');
        if (btnC) btnC.onclick = () => switchTo('cache');
        if (!closeBtn.dataset.cmDiffCleanup) {
            closeBtn.dataset.cmDiffCleanup = '1';
            closeBtn.addEventListener('click', () => root.TVCacheManagerUI?.clearDiffReview?.());
        }
        switchTo(defaultTab === 'cache' ? 'cache' : 'timing');
    }

    const api = { mount };
    if (root) root.TVDtHubTabs = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
