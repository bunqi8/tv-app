/**
 * Lazy orchestrator for `window.TVStudyDraw`.
 * Zero <head> budget cost; loads anchor_math -> scene_store -> canvas_renderer -> host_adapter.
 */
(function (root) {
    'use strict';
    if (root.TVStudyDraw && root.TVStudyDraw.isCanvasAvailable) return;
    var BASE = 'features/study_draw/';
    var VER = '20261223sd7';
    if (typeof root.TVLazyLoadFeature !== 'function') return;

    root.__tvStudyDrawReady = (async function () {
        await root.TVLazyLoadFeature(BASE + 'anchor_math.js?v=' + VER, { immediate: true });
        await root.TVLazyLoadFeature(BASE + 'scene_store.js?v=' + VER, { immediate: true });
        await root.TVLazyLoadFeature(BASE + 'canvas_renderer.js?v=' + VER, { immediate: true });
        await root.TVLazyLoadFeature(BASE + 'host_adapter.js?v=' + VER, { immediate: true });
        if (root.TVStudyDraw && typeof root.TVStudyDraw.flushPending === 'function') {
            root.TVStudyDraw.flushPending();
        }
        try { root.dispatchEvent(new CustomEvent('tv:studyDrawReady')); } catch (_) {}
        return root.TVStudyDraw;
    })();
})(typeof window !== 'undefined' ? window : globalThis);
