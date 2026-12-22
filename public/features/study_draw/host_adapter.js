/**
 * Host lifecycle & study-instance binding adapter for TVStudyDraw.
 * - Assigns unique instanceId per study (never colliding globals)
 * - Binds to the exact (chartWidget, studyId, symbol, resolution)
 * - Handles edit/init gen bumping, eye-icon hide/show, resize, TF/symbol switch, destroy
 * - Queues pre-load scenes so indicators never flicker during lazy load
 */
(function (root) {
    'use strict';

    var storeFactory = root.TVStudyDrawStoreFactory;
    var renderer = root.TVStudyDrawRenderer;
    var math = root.TVStudyDrawMath;
    var _store = storeFactory ? storeFactory.createSceneStore() : null;
    var _seq = 0;
    var _instMeta = new WeakMap();
    var _pending = [];
    var MAX_PENDING = 24;

    function getMeta(instance) {
        if (!instance || typeof instance !== 'object') return null;
        var m = _instMeta.get(instance);
        if (!m) {
            m = {
                instanceId: 'sd_' + (++_seq),
                name: '',
                studyId: null,
                chart: null,
                chartWidget: null,
                gen: 0,
                visUnsub: null,
                visEvUnsub: null
            };
            _instMeta.set(instance, m);
        }
        return m;
    }

    function registerStudyMeta(instance, indDef) {
        var m = getMeta(instance);
        if (!m || !indDef) return null;
        m.name = String(indDef.name || (indDef.metainfo && indDef.metainfo.name) || m.name || '');
        if (!instance._tvSdId) instance._tvSdId = m.instanceId;
        return m.instanceId;
    }

    function resolveStudyId(instance, chart, explicitStudyId) {
        var m = getMeta(instance);
        if (!m) return null;
        if (explicitStudyId) { m.studyId = explicitStudyId; return explicitStudyId; }
        if (m.studyId) return m.studyId;
        var cw = chart && chart._chartWidget;
        if (!cw || !_store) return null;
        var existingMap = _store.getSceneMap(cw);
        var claimed = new Set();
        if (existingMap) {
            for (var sc of existingMap.values()) {
                if (sc && sc.studyId && sc.instanceId !== m.instanceId) claimed.add(sc.studyId);
            }
        }
        var targetName = m.name.toLowerCase();
        try {
            var studies = typeof chart.getAllStudies === 'function' ? chart.getAllStudies() : [];
            for (var i = 0; i < studies.length; i++) {
                var st = studies[i];
                if (!st || !st.id || claimed.has(st.id)) continue;
                var n = String(st.name || '').toLowerCase();
                if (targetName && (n === targetName || n.indexOf(targetName) >= 0)) {
                    m.studyId = st.id;
                    return st.id;
                }
            }
        } catch (_) {}
        return null;
    }

    function bindVisibility(instance, chart, source) {
        var m = getMeta(instance);
        if (!m || !source || m.visSource === source) return;
        if (m.visUnsub) { try { m.visUnsub(); } catch (_) {} m.visUnsub = null; }
        if (m.visEvUnsub) { try { m.visEvUnsub(); } catch (_) {} m.visEvUnsub = null; }
        m.visSource = source;
        var cw = chart && chart._chartWidget;
        var applyVis = function (vis) {
            if (!_store || !cw) return;
            _store.setVisible(cw, m.instanceId, vis);
            if (renderer) renderer.requestRepaint(chart);
        };
        try {
            var props = typeof source.properties === 'function' ? source.properties() : source._properties;
            var visProp = props && props.visible;
            if (visProp && typeof visProp.subscribe === 'function') {
                var fn = function () { applyVis(Boolean(visProp.value())); };
                visProp.subscribe(m, fn);
                m.visUnsub = function () { if (typeof visProp.unsubscribe === 'function') visProp.unsubscribe(m); };
            }
        } catch (_) {}
        try {
            if (typeof source.onVisibilityChanged === 'function') {
                var ev = source.onVisibilityChanged();
                if (ev && typeof ev.subscribe === 'function') {
                    var fn2 = function () { applyVis(!(source.isSourceHidden && source.isSourceHidden())); };
                    ev.subscribe(m, fn2);
                    m.visEvUnsub = function () { if (typeof ev.unsubscribe === 'function') ev.unsubscribe(m); };
                }
            }
        } catch (_) {}
    }

    function isCanvasAvailable(chart) {
        return Boolean(_store && renderer && chart && renderer.supportsCanvasDraw(chart));
    }

    function beginGeneration(instance, chart) {
        var m = getMeta(instance);
        if (!m) return 1;
        m.gen += 1;
        var target = chart || m.chart;
        var cw = target && target._chartWidget;
        if (_store && cw) {
            _store.beginGeneration(cw, m.instanceId);
            if (renderer) renderer.requestRepaint(target);
        }
        return m.gen;
    }

    function syncScene(instance, chart, payload, opts) {
        if (!instance || !chart) return false;
        if (!_store || !renderer || !renderer.supportsCanvasDraw(chart)) {
            return false;
        }
        var o = opts || {};
        var m = getMeta(instance);
        var cw = chart._chartWidget;
        if (!cw) return false;
        if (m.chartWidget && m.chartWidget !== cw) {
            _store.deleteInstance(m.chartWidget, m.instanceId);
        }
        m.chart = chart;
        m.chartWidget = cw;
        var studyId = resolveStudyId(instance, chart, o.studyId);
        if (o.source) bindVisibility(instance, chart, o.source);
        var visible = true;
        if (o.source && typeof o.source.isSourceHidden === 'function' && o.source.isSourceHidden()) visible = false;
        else if (o.visible === false) visible = false;

        var sym = o.symbol;
        var res = o.resolution;
        if (sym === undefined && typeof chart.symbol === 'function') { try { sym = chart.symbol(); } catch (_) {} }
        if (res === undefined && typeof chart.resolution === 'function') { try { res = chart.resolution(); } catch (_) {} }

        var applyRes = _store.setScene(cw, m.instanceId, payload, {
            studyId: studyId,
            name: m.name || o.name || '',
            paneIndex: o.paneIndex !== undefined ? o.paneIndex : 0,
            symbol: sym,
            resolution: res,
            visible: visible,
            gen: o.gen !== undefined ? o.gen : m.gen,
            caps: o.caps
        });
        if (applyRes.applied) {
            renderer.attach(chart, _store);
            renderer.requestRepaint(chart);
        }
        return Boolean(applyRes.applied);
    }

    function clearInstance(instance) {
        var m = instance ? _instMeta.get(instance) : null;
        if (!m) return;
        m.gen += 1;
        if (_store && m.chartWidget) {
            _store.deleteInstance(m.chartWidget, m.instanceId);
            if (renderer && m.chart) renderer.requestRepaint(m.chart);
        }
    }

    function destroyInstance(instance) {
        var m = instance ? _instMeta.get(instance) : null;
        if (!m) return;
        if (m.visUnsub) { try { m.visUnsub(); } catch (_) {} m.visUnsub = null; }
        if (m.visEvUnsub) { try { m.visEvUnsub(); } catch (_) {} m.visEvUnsub = null; }
        m.visSource = null;
        clearInstance(instance);
        m.chart = null;
        m.chartWidget = null;
        m.studyId = null;
    }

    function queuePending(fn) {
        if (typeof fn !== 'function') return;
        if (_pending.length >= MAX_PENDING) _pending.shift();
        _pending.push(fn);
    }

    function flushPending() {
        var batch = _pending.splice(0, _pending.length);
        for (var i = 0; i < batch.length; i++) {
            try { batch[i](); } catch (_) {}
        }
    }

    function ovVal(ov, flatKey, toolPrefix, defaultVal) {
        if (!ov) return defaultVal;
        if (ov[flatKey] !== undefined) return ov[flatKey];
        if (toolPrefix && ov[toolPrefix + '.' + flatKey] !== undefined) return ov[toolPrefix + '.' + flatKey];
        return defaultVal;
    }

    function convertLegacyShapes(desiredShapes) {
        var scene = { lines: [], boxes: [], labels: [], linefills: [], polylines: [], tables: [] };
        var list = Array.isArray(desiredShapes) ? desiredShapes : [];
        for (var i = 0; i < list.length; i++) {
            var it = list[i];
            if (!it) continue;
            var opts = it.options || {};
            var ov = opts.overrides || {};
            var shp = opts.shape || '';

            if (it.type === 'linefill') {
                scene.linefills.push(it);
                continue;
            }
            if (it.type === 'multipoint' && Array.isArray(it.points) && it.points.length >= 2) {
                var p0 = it.points[0] || {}, p1 = it.points[1] || {};
                if (it.isLinefill) {
                    scene.linefills.push({
                        t1: p0.time, off1: p0.barOffset || 0, atLast1: Boolean(p0.atLast),
                        t2: p1.time, off2: p1.barOffset || 0, atLast2: Boolean(p1.atLast),
                        p1a: p0.price, p1b: p0.price, p2a: p1.price, p2b: p1.price,
                        color: ovVal(ov, 'backgroundColor', 'linetoolrectangle', 'rgba(128,128,128,0.15)')
                    });
                } else if (shp === 'rectangle') {
                    var fillBg = ovVal(ov, 'fillBackground', 'linetoolrectangle', true) !== false;
                    var drawBd = ovVal(ov, 'drawBorder', 'linetoolrectangle', true) !== false;
                    var bw = Number(ovVal(ov, 'linewidth', 'linetoolrectangle', drawBd ? 1 : 0)) || 0;
                    scene.boxes.push({
                        t1: p0.time, off1: p0.barOffset || 0, atLast1: Boolean(p0.atLast),
                        t2: p1.time, off2: p1.barOffset || 0, atLast2: Boolean(p1.atLast),
                        top: Math.max(p0.price, p1.price),
                        bottom: Math.min(p0.price, p1.price),
                        bgColor: fillBg ? ovVal(ov, 'backgroundColor', 'linetoolrectangle', null) : null,
                        borderColor: (drawBd && bw > 0) ? ovVal(ov, 'borderColor', 'linetoolrectangle', ovVal(ov, 'color', 'linetoolrectangle', null)) : null,
                        borderWidth: bw,
                        borderStyle: ovVal(ov, 'linestyle', 'linetoolrectangle', 0),
                        text: opts.text || ''
                    });
                } else {
                    scene.lines.push({
                        t1: p0.time, off1: p0.barOffset || 0, atLast1: Boolean(p0.atLast),
                        t2: p1.time, off2: p1.barOffset || 0, atLast2: Boolean(p1.atLast),
                        p1: p0.price, p2: p1.price,
                        color: ovVal(ov, 'linecolor', 'linetooltrendline', ovVal(ov, 'color', 'linetooltrendline', '#2962ff')),
                        width: Number(ovVal(ov, 'linewidth', 'linetooltrendline', 1)) || 1,
                        style: ovVal(ov, 'linestyle', 'linetooltrendline', 0),
                        extend: opts.extend || 'none'
                    });
                }
            } else if (it.point && shp === 'text') {
                var pt = it.point;
                var fBg = Boolean(ovVal(ov, 'fillBackground', 'linetooltext', false));
                var dBd = Boolean(ovVal(ov, 'drawBorder', 'linetooltext', false));
                var bgC = fBg ? ovVal(ov, 'backgroundColor', 'linetooltext', null) : null;
                var bdC = dBd ? ovVal(ov, 'borderColor', 'linetooltext', null) : null;
                if (bgC === 'rgba(0,0,0,0)') bgC = null;
                if (bdC === 'rgba(0,0,0,0)') bdC = null;
                scene.labels.push({
                    t: pt.time, off: pt.barOffset || 0, atLast: Boolean(pt.atLast),
                    price: pt.price,
                    text: opts.text || '',
                    color: ovVal(ov, 'textColor', 'linetooltext', ovVal(ov, 'color', 'linetooltext', undefined)),
                    size: Number(ovVal(ov, 'fontsize', 'linetooltext', 10)) || 10,
                    bold: Boolean(ovVal(ov, 'bold', 'linetooltext', false)),
                    bgColor: bgC,
                    borderColor: bdC,
                    style: (bgC || bdC) ? 'pill' : 'none',
                    interp: opts.interp !== undefined ? Boolean(opts.interp) : !(bgC || bdC),
                    tooltip: opts.tooltip || ''
                });
            }
        }
        return scene;
    }

    function syncLegacyShapes(instance, chart, desiredShapes, opts) {
        return syncScene(instance, chart, convertLegacyShapes(desiredShapes), opts);
    }

    function getStats(chart) {
        var cw = chart && chart._chartWidget;
        return _store && cw ? _store.getStats(cw) : { scenes: 0, visibleScenes: 0, totalItems: 0 };
    }

    root.TVStudyDraw = {
        registerStudyMeta: registerStudyMeta,
        isCanvasAvailable: isCanvasAvailable,
        beginGeneration: beginGeneration,
        syncScene: syncScene,
        convertLegacyShapes: convertLegacyShapes,
        syncLegacyShapes: syncLegacyShapes,
        clearInstance: clearInstance,
        destroyInstance: destroyInstance,
        queuePending: queuePending,
        flushPending: flushPending,
        getStats: getStats,
        math: math
    };
})(typeof window !== 'undefined' ? window : globalThis);
