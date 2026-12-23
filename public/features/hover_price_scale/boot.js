/**
 * Ordered & Parallel Sub-Module Loader for Hover Price Scale & Chart Bridge (`features/hover_price_scale/*`)
 */
(function (window) {
    'use strict';
    if (window.__tvHoverScaleBootLoad) return;
    const load = (path) => window.TVLazyLoadFeature(path, { immediate: true });
    window.__tvHoverScaleBootLoad = load('features/tv_chart_bridge.js?v=20261218tcb1')
        .then(() => Promise.all([
            load('features/hover_price_scale/order_tracer.js?v=20261218ot1'),
            load('features/hover_price_scale/confirm_card_css.js?v=20261218css1'),
            load('features/hover_price_scale/canvas_card_shapes.js?v=20261218ccs1'),
            load('features/hover_price_scale/order_line_hit.js?v=20261224olh4'),
            load('features/hover_price_scale/avg_entry_line.js?v=20261224ael2'),
            load('features/hover_price_scale/target_display_mode.js?v=20261224tdm1'),
            load('features/hover_price_scale/cluster_confirm_scope.js?v=20261224ccs2'),
            load('features/hover_price_scale/safe_hover_zone.js?v=20261224shz5'),
            load('features/hover_price_scale/rail_trunk.js?v=20261224rt1'),
            load('features/hover_price_scale/price_scale_zoom.js?v=20261224psz3'),
            load('features/hover_price_scale/universal_pill.js?v=20261224uop4'),
            load('features/hover_price_scale/crosshair_rail_ui.js?v=20261224cru2'),
            load('features/hover_price_scale/crosshair_quick_rail.js?v=20261224qr7')
        ]))
        .then(() => load('features/hover_price_scale.js?v=20261224hps24'));
})(window);
