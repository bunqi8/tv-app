/**
 * Per-chart, per-instance drawing scene store for TVStudyDraw.
 * Scoped via WeakMap<chartKey, Map<instanceId, Scene>> — zero globals,
 * zero localStorage writes, automatic GC when chart widgets are destroyed,
 * generation-guarded updates, and FIFO oldest-first eviction.
 */
(function (root) {
    'use strict';

    var math = (typeof root !== 'undefined' && root.TVStudyDrawMath)
        ? root.TVStudyDrawMath
        : (typeof require === 'function' ? require('./anchor_math.js') : null);

    var DEFAULT_CAPS = {
        lines: 1200,
        boxes: 800,
        labels: 1000,
        linefills: 400,
        polylines: 200,
        tables: 16
    };

    function capList(arr, maxLen) {
        if (!Array.isArray(arr) || !arr.length) return [];
        var lim = Number.isFinite(maxLen) && maxLen >= 0 ? Math.floor(maxLen) : 1000;
        if (lim === 0) return [];
        return arr.length > lim ? arr.slice(arr.length - lim) : arr.slice();
    }

    function normalizeSec(t) {
        return math ? math.normalizeSec(t) : (Number(t) >= 1e10 ? Math.floor(Number(t) / 1000) : Math.floor(Number(t) || 0));
    }

    function computeLineMaxTime(ln) {
        if (!ln) return 0;
        if (ln.extend === 'right' || ln.extend === 'both' || ln.off1 > 0 || ln.off2 > 0 || ln.atLast1 || ln.atLast2) return Infinity;
        return Math.max(normalizeSec(ln.t1), normalizeSec(ln.t2));
    }

    function computeBoxMaxTime(bx) {
        if (!bx) return 0;
        if (bx.extend === 'right' || bx.extend === 'both' || bx.off2 > 0 || bx.atLast2) return Infinity;
        return Math.max(normalizeSec(bx.t1), normalizeSec(bx.t2));
    }

    function computeLabelMaxTime(lb) {
        if (!lb) return 0;
        if (lb.off > 0 || lb.atLast) return Infinity;
        return Math.max(normalizeSec(lb.t), normalizeSec(lb.t2 || 0));
    }

    function computeFillMaxTime(fl) {
        if (!fl) return 0;
        if (fl.extend === 'right' || fl.extend === 'both' || fl.off2 > 0 || fl.atLast2) return Infinity;
        return Math.max(normalizeSec(fl.t1), normalizeSec(fl.t2));
    }

    function computePolyMaxTime(pl) {
        if (!pl || !Array.isArray(pl.points) || !pl.points.length) return 0;
        var mx = 0;
        for (var i = 0; i < pl.points.length; i++) {
            var p = pl.points[i];
            if (!p) continue;
            if (p.atLast || p.off > 0) return Infinity;
            var ts = normalizeSec(p.t !== undefined ? p.t : p.time);
            if (ts > mx) mx = ts;
        }
        return mx;
    }

    function sortByMaxTime(list, fn) {
        if (!list.length) return list;
        for (var i = 0; i < list.length; i++) list[i]._maxTimeSec = fn(list[i]);
        list.sort(function (a, b) {
            var ma = a._maxTimeSec, mb = b._maxTimeSec;
            if (ma === mb) return 0;
            if (ma === Infinity) return 1;
            if (mb === Infinity) return -1;
            return ma - mb;
        });
        return list;
    }

    function createSceneStore() {
        var _byChart = new WeakMap();
        var _chartRefs = new Set(); // tiny set of chartKey objects only if explicitly tracked for stats; WeakMap owns scenes

        function getMap(chartKey, create) {
            if (!chartKey || (typeof chartKey !== 'object' && typeof chartKey !== 'function')) return null;
            var m = _byChart.get(chartKey);
            if (!m && create) {
                m = new Map();
                _byChart.set(chartKey, m);
            }
            return m || null;
        }

        function register(chartKey, instanceId, meta) {
            var m = getMap(chartKey, true);
            if (!m || !instanceId) return null;
            var existing = m.get(instanceId);
            if (existing) {
                if (meta) {
                    if (meta.studyId !== undefined) existing.studyId = meta.studyId;
                    if (meta.paneIndex !== undefined) existing.paneIndex = Number(meta.paneIndex) || 0;
                    if (meta.symbol !== undefined) existing.symbol = math ? math.normSymbol(meta.symbol) : String(meta.symbol || '').toUpperCase();
                    if (meta.resolution !== undefined) existing.resolution = math ? math.normResolution(meta.resolution) : String(meta.resolution || '').toUpperCase();
                    if (meta.name !== undefined) existing.name = String(meta.name || '');
                    if (meta.caps) existing.caps = Object.assign({}, DEFAULT_CAPS, meta.caps);
                }
                return existing;
            }
            var info = meta || {};
            var sc = {
                instanceId: instanceId,
                studyId: info.studyId || null,
                studySeen: Boolean(info.studyId),
                name: String(info.name || ''),
                paneIndex: Number(info.paneIndex) || 0,
                symbol: math ? math.normSymbol(info.symbol) : String(info.symbol || '').toUpperCase(),
                resolution: math ? math.normResolution(info.resolution) : String(info.resolution || '').toUpperCase(),
                gen: 0,
                visible: info.visible !== false,
                caps: Object.assign({}, DEFAULT_CAPS, info.caps || {}),
                lines: [],
                boxes: [],
                labels: [],
                linefills: [],
                polylines: [],
                tables: [],
                updatedAt: Date.now()
            };
            m.set(instanceId, sc);
            return sc;
        }

        function beginGeneration(chartKey, instanceId) {
            var m = getMap(chartKey, false);
            var sc = m ? m.get(instanceId) : null;
            if (!sc) return 1;
            sc.gen += 1;
            sc.lines = [];
            sc.boxes = [];
            sc.labels = [];
            sc.linefills = [];
            sc.polylines = [];
            sc.tables = [];
            sc.updatedAt = Date.now();
            return sc.gen;
        }

        function setScene(chartKey, instanceId, payload, opts) {
            var o = opts || {};
            var sc = register(chartKey, instanceId, o);
            if (!sc) return { applied: false, reason: 'no_chart' };
            if (o.gen !== undefined && Number(o.gen) < sc.gen) {
                return { applied: false, reason: 'stale_gen', gen: sc.gen };
            }
            if (o.gen !== undefined && Number(o.gen) > sc.gen) sc.gen = Number(o.gen);
            if (o.studyId) {
                sc.studyId = o.studyId;
                sc.studySeen = true;
            }
            if (o.symbol !== undefined) sc.symbol = math ? math.normSymbol(o.symbol) : String(o.symbol || '').toUpperCase();
            if (o.resolution !== undefined) sc.resolution = math ? math.normResolution(o.resolution) : String(o.resolution || '').toUpperCase();
            if (o.visible !== undefined) sc.visible = Boolean(o.visible);
            if (o.paneIndex !== undefined) sc.paneIndex = Number(o.paneIndex) || 0;

            var p = payload || {};
            var caps = sc.caps;
            // FIFO eviction: keep newest tail (never drop newest on unshift-style inputs!)
            sc.lines = sortByMaxTime(capList(p.lines, caps.lines), computeLineMaxTime);
            sc.boxes = sortByMaxTime(capList(p.boxes, caps.boxes), computeBoxMaxTime);
            sc.labels = sortByMaxTime(capList(p.labels, caps.labels), computeLabelMaxTime);
            sc.linefills = sortByMaxTime(capList(p.linefills, caps.linefills), computeFillMaxTime);
            sc.polylines = sortByMaxTime(capList(p.polylines, caps.polylines), computePolyMaxTime);
            sc.tables = capList(p.tables, caps.tables);
            sc.updatedAt = Date.now();
            return {
                applied: true,
                gen: sc.gen,
                counts: {
                    lines: sc.lines.length,
                    boxes: sc.boxes.length,
                    labels: sc.labels.length,
                    linefills: sc.linefills.length,
                    polylines: sc.polylines.length,
                    tables: sc.tables.length
                }
            };
        }

        function setVisible(chartKey, instanceId, visible) {
            var m = getMap(chartKey, false);
            var sc = m ? m.get(instanceId) : null;
            if (!sc) return false;
            sc.visible = Boolean(visible);
            return true;
        }

        function deleteInstance(chartKey, instanceId) {
            var m = getMap(chartKey, false);
            if (!m) return false;
            return m.delete(instanceId);
        }

        function clearChart(chartKey) {
            var m = getMap(chartKey, false);
            if (!m) return false;
            m.clear();
            _byChart.delete(chartKey);
            return true;
        }

        function getScenes(chartKey) {
            var m = getMap(chartKey, false);
            return m ? Array.from(m.values()) : [];
        }

        function getSceneMap(chartKey) {
            return getMap(chartKey, false);
        }

        function hasVisible(chartKey, paneIndex) {
            var m = getMap(chartKey, false);
            if (!m || !m.size) return false;
            for (var sc of m.values()) {
                if (!sc || !sc.visible) continue;
                if (paneIndex !== undefined && sc.paneIndex !== paneIndex) continue;
                if (sc.lines.length || sc.boxes.length || sc.labels.length || sc.linefills.length || sc.polylines.length || sc.tables.length) {
                    return true;
                }
            }
            return false;
        }

        function getStats(chartKey) {
            var m = getMap(chartKey, false);
            var stats = { scenes: 0, visibleScenes: 0, lines: 0, boxes: 0, labels: 0, linefills: 0, polylines: 0, tables: 0, totalItems: 0 };
            if (!m) return stats;
            for (var sc of m.values()) {
                if (!sc) continue;
                stats.scenes++;
                if (sc.visible) stats.visibleScenes++;
                stats.lines += sc.lines.length;
                stats.boxes += sc.boxes.length;
                stats.labels += sc.labels.length;
                stats.linefills += sc.linefills.length;
                stats.polylines += sc.polylines.length;
                stats.tables += sc.tables.length;
            }
            stats.totalItems = stats.lines + stats.boxes + stats.labels + stats.linefills + stats.polylines + stats.tables;
            return stats;
        }

        void _chartRefs;

        return {
            DEFAULT_CAPS: DEFAULT_CAPS,
            register: register,
            beginGeneration: beginGeneration,
            setScene: setScene,
            setVisible: setVisible,
            deleteInstance: deleteInstance,
            clearChart: clearChart,
            getScenes: getScenes,
            getSceneMap: getSceneMap,
            hasVisible: hasVisible,
            getStats: getStats
        };
    }

    var api = { createSceneStore: createSceneStore, DEFAULT_CAPS: DEFAULT_CAPS };
    if (root) root.TVStudyDrawStoreFactory = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
