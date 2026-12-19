/**
 * Ordered & Parallel Sub-Module Loader for Modular Bar Replay (`features/replay/*`)
 */
(function (window) {
    'use strict';
    if (window.__tvBarReplayLoad) return;
    const load = (path) => window.TVLazyLoadFeature(path, { immediate: true });
    window.__tvBarReplayLoad = load('features/replay/math.js?v=20261219rpm2')
        .then(() => Promise.all([
            load('features/replay/trade_overlay.js?v=20261217rpo1'),
            load('features/replay/modals_ui.js?v=20261217rpd1'),
            load('features/replay/speed_menu_ui.js?v=20261217rps1'),
            load('features/replay/menus_ui.js?v=20261217rpu1')
        ]))
        .then(() => load('features/bar_replay.js?v=20261219rp39'));
})(window);
