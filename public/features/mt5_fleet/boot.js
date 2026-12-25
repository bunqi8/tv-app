/**
 * Sequential + Parallel Lazy Loader for MT5 Fleet Manager Modules (`features/mt5_fleet/boot.js`)
 */
(function bootMt5Fleet(global) {
    'use strict';

    if (global.__tvMt5FleetLoadPromise) return;
    if (global.TVMt5FleetUI && global.TVMt5FleetUI.isReady()) {
        global.__tvMt5FleetLoadPromise = Promise.resolve();
        return;
    }

    const load = (rel) => {
        if (typeof global.TVLazyLoadFeature === 'function') {
            return global.TVLazyLoadFeature(rel, { immediate: true });
        }
        return new Promise((resolve) => {
            const s = document.createElement('script');
            s.src = rel;
            s.async = false;
            s.onload = () => resolve();
            s.onerror = () => resolve();
            document.head.appendChild(s);
        });
    };

    const ver = '20261226fm10';
    global.__tvMt5FleetLoadPromise = load(`features/mt5_fleet/styles.js?v=${ver}`)
        .then(() => Promise.all([
            load(`features/mt5_fleet/accounts_view.js?v=${ver}`),
            load(`features/mt5_fleet/bridges_view.js?v=${ver}`),
            load(`features/mt5_fleet/parquet_view.js?v=${ver}`),
            load(`features/mt5_fleet/gist_auto.js?v=${ver}`),
        ]))
        .then(() => load(`features/mt5_fleet/index.js?v=${ver}`))
        .then(() => {
            if (global.MT5UI && global.MT5UI.isOpen && typeof global.MT5UI.renderModal === 'function') {
                global.MT5UI.renderModal();
            }
        })
        .catch(() => {});
})(typeof window !== 'undefined' ? window : globalThis);
