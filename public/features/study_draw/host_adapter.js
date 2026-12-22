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
    var _ownerByStudy = new WeakMap(); // WeakMap<chartWidget, Map<studyId, { inst, meta }>>
    var _pending = [];
    var MAX_PENDING = 24;

    function getOwnerMap(cw, create) {
        if (!cw || (typeof cw !== 'object' && typeof cw !== 'function')) return null;
        var om = _ownerByStudy.get(cw);
        if (!om && create) { om = new Map(); _ownerByStudy.set(cw, om); }
        return om || null;
    }

    function detachListeners(m) {
        if (!m) return;
        if (m.reRenderTimer) { clearTimeout(m.reRenderTimer); m.reRenderTimer = null; }
        if (m.visUnsub) { try { m.visUnsub(); } catch (_) {} m.visUnsub = null; }
        if (m.visEvUnsub) { try { m.visEvUnsub(); } catch (_) {} m.visEvUnsub = null; }
        m.visSource = null;
    }

    function claimStudyOwner(cw, studyId, instance, m) {
        if (!cw || !studyId || !m) return;
        var om = getOwnerMap(cw, true);
        var prev = om.get(studyId);
        if (prev && prev.inst !== instance) {
            // Another live/leaked instance previously owned this exact studyId — retire it cleanly!
            var pm = prev.meta;
            if (pm) {
                pm.superseded = true;
                detachListeners(pm);
                if (_store) _store.deleteInstance(cw, pm.instanceId);
            }
        }
        // Defense-in-depth: remove any orphaned scene in _store sharing this exact studyId
        var sMap = _store ? _store.getSceneMap(cw) : null;
        if (sMap) {
            for (var sc of sMap.values()) {
                if (sc && sc.studyId === studyId && sc.instanceId !== m.instanceId) {
                    sMap.delete(sc.instanceId);
                }
            }
        }
        om.set(studyId, { inst: instance, meta: m });
    }

    function releaseStudyOwner(cw, studyId, instance) {
        if (!cw || !studyId) return;
        var om = getOwnerMap(cw, false);
        if (!om) return;
        var cur = om.get(studyId);
        if (cur && cur.inst === instance) om.delete(studyId);
    }

    function normBaseStudyName(s) {
        return String(s || '').toLowerCase()
            .replace(/\s*\([v]?\d+(\.\d+)*\)\s*/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function isStudyVisible(source) {
        if (!source) return true;
        try { if (typeof source.isVisible === 'function' && !source.isVisible()) return false; } catch (_) {}
        try { if (typeof source.isSourceHidden === 'function' && source.isSourceHidden()) return false; } catch (_) {}
        try {
            var props = typeof source.properties === 'function' ? source.properties() : source._properties;
            var vp = props && (props.visible || (props.childs && typeof props.childs === 'function' && props.childs().visible));
            if (vp && typeof vp.value === 'function' && !vp.value()) return false;
        } catch (_) {}
        return true;
    }

    function hasSceneItems(cw, instanceId) {
        var m = _store && cw ? _store.getSceneMap(cw) : null;
        var sc = m ? m.get(instanceId) : null;
        if (!sc) return false;
        return Boolean(sc.lines.length || sc.boxes.length || sc.labels.length || sc.linefills.length || sc.polylines.length || sc.tables.length);
    }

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
                superseded: false,
                visSource: null,
                visUnsub: null,
                visEvUnsub: null,
                reRenderTimer: null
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
        var studies = [];
        try { studies = typeof chart.getAllStudies === 'function' ? chart.getAllStudies() : []; } catch (_) {}
        if (m.studyId && studies.length) {
            var stillExists = false;
            for (var e = 0; e < studies.length; e++) {
                if (studies[e] && studies[e].id === m.studyId) { stillExists = true; break; }
            }
            if (!stillExists) {
                releaseStudyOwner(m.chartWidget, m.studyId, instance);
                m.studyId = null;
            }
        }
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
        var om = getOwnerMap(cw, false);
        if (om) {
            for (var pair of om.entries()) {
                if (pair[1] && pair[1].inst !== instance) claimed.add(pair[0]);
            }
        }
        var targetName = normBaseStudyName(m.name);
        if (!targetName) return null;
        try {
            // Pass 1: exact normalized name match (prevents "Smart Money Concepts" hijacking "... with Fib")
            var exactMatches = [];
            for (var eIdx = 0; eIdx < studies.length; eIdx++) {
                var eSt = studies[eIdx];
                if (eSt && eSt.id && normBaseStudyName(eSt.name) === targetName) exactMatches.push(eSt);
            }
            // If exactly 1 study with this name exists on the chart, claim it even if a leaked/stale
            // instance still held ownership — claimStudyOwner retires the stale instance cleanly.
            if (exactMatches.length === 1) {
                m.studyId = exactMatches[0].id;
                return exactMatches[0].id;
            }
            for (var i = 0; i < exactMatches.length; i++) {
                var st = exactMatches[i];
                if (claimed.has(st.id)) continue;
                m.studyId = st.id;
                return st.id;
            }
            // Pass 2: safe substring fallback only when target doesn't collide with distinct SMC variants
            var wantFib = targetName.indexOf('fib') >= 0;
            var wantMajor = targetName.indexOf('major swing') >= 0;
            var wantDebug = targetName.indexOf('debug') >= 0;
            for (var j = 0; j < studies.length; j++) {
                var st2 = studies[j];
                if (!st2 || !st2.id || claimed.has(st2.id)) continue;
                var n2 = normBaseStudyName(st2.name);
                if (n2.indexOf(targetName) < 0) continue;
                if (!wantFib && n2.indexOf('fib') >= 0) continue;
                if (!wantMajor && n2.indexOf('major swing') >= 0) continue;
                if (!wantDebug && n2.indexOf('debug') >= 0) continue;
                m.studyId = st2.id;
                return st2.id;
            }
        } catch (_) {}
        return null;
    }

    function scheduleReRender(instance, m) {
        if (!instance || instance._isDestroyed || (m && m.superseded) || typeof instance.renderDrawings !== 'function') return;
        if (m.reRenderTimer) clearTimeout(m.reRenderTimer);
        m.reRenderTimer = setTimeout(function () {
            m.reRenderTimer = null;
            if (!instance._isDestroyed && !m.superseded) {
                try { instance.renderDrawings(); } catch (_) {}
            }
        }, 30);
    }

    function bindVisibility(instance, chart, source) {
        var m = getMeta(instance);
        if (!m || !source || m.superseded || m.visSource === source) return;
        detachListeners(m);
        m.visSource = source;
        var applyVis = function () {
            if (m.superseded || instance._isDestroyed) return;
            var cw = m.chartWidget || (chart && chart._chartWidget);
            var targetChart = m.chart || chart;
            var vis = isStudyVisible(source);
            var hadScene = Boolean(_store && cw && _store.setVisible(cw, m.instanceId, vis));
            if (vis && (!hadScene || !hasSceneItems(cw, m.instanceId))) {
                scheduleReRender(instance, m);
            } else if (renderer && targetChart) {
                renderer.requestRepaint(targetChart);
            }
        };
        try {
            var props = typeof source.properties === 'function' ? source.properties() : source._properties;
            var visProp = props && (props.visible || (props.childs && typeof props.childs === 'function' && props.childs().visible));
            if (visProp && typeof visProp.subscribe === 'function') {
                visProp.subscribe(m, applyVis);
                m.visUnsub = function () { if (typeof visProp.unsubscribe === 'function') visProp.unsubscribe(m); };
            }
        } catch (_) {}
        try {
            if (typeof source.onVisibilityChanged === 'function') {
                var ev = source.onVisibilityChanged();
                if (ev && typeof ev.subscribe === 'function') {
                    ev.subscribe(m, applyVis);
                    m.visEvUnsub = function () { if (typeof ev.unsubscribe === 'function') ev.unsubscribe(m); };
                }
            }
        } catch (_) {}
    }

    function setVisible(instance, visible, chart) {
        var m = instance ? _instMeta.get(instance) : null;
        if (!m || !_store) return false;
        var cw = m.chartWidget || (chart && chart._chartWidget);
        if (!cw) return false;
        var ok = _store.setVisible(cw, m.instanceId, visible);
        if (renderer && (m.chart || chart)) renderer.requestRepaint(m.chart || chart);
        return ok;
    }

    function bindHidden(instance, chart, source, studyId) {
        if (!instance || !chart) return false;
        var m = getMeta(instance);
        var cw = chart._chartWidget;
        if (!m || !cw || m.superseded) return false;
        m.chart = chart;
        m.chartWidget = cw;
        var resolvedId = resolveStudyId(instance, chart, studyId);
        if (resolvedId) claimStudyOwner(cw, resolvedId, instance, m);
        if (source) bindVisibility(instance, chart, source);
        if (_store) _store.setVisible(cw, m.instanceId, false);
        if (renderer) renderer.requestRepaint(chart);
        return true;
    }

    function isCanvasAvailable(chart) {
        return Boolean(_store && renderer && chart && renderer.supportsCanvasDraw(chart));
    }

    function beginGeneration(instance, chart) {
        var m = getMeta(instance);
        if (!m) return 1;
        m.superseded = false;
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
        if (m.superseded) return false;
        var cw = chart._chartWidget;
        if (!cw) return false;
        if (m.chartWidget && m.chartWidget !== cw) {
            releaseStudyOwner(m.chartWidget, m.studyId, instance);
            _store.deleteInstance(m.chartWidget, m.instanceId);
        }
        m.chart = chart;
        m.chartWidget = cw;
        var studyId = resolveStudyId(instance, chart, o.studyId);
        if (studyId) claimStudyOwner(cw, studyId, instance, m);
        if (o.source) bindVisibility(instance, chart, o.source);
        var visible = true;
        if (o.source && !isStudyVisible(o.source)) visible = false;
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
        detachListeners(m);
        if (m.chartWidget && m.studyId) releaseStudyOwner(m.chartWidget, m.studyId, instance);
        clearInstance(instance);
        m.chart = null;
        m.chartWidget = null;
        m.studyId = null;
        m.superseded = false;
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
        setVisible: setVisible,
        bindHidden: bindHidden,
        clearInstance: clearInstance,
        destroyInstance: destroyInstance,
        queuePending: queuePending,
        flushPending: flushPending,
        getStats: getStats,
        math: math
    };
})(typeof window !== 'undefined' ? window : globalThis);
