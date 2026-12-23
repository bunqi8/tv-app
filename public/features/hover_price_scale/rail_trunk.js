/**
 * Shared Bracket Trunk & Cluster Peer Adapter Helpers (`window.TVRailTrunk`)
 * Pure, DOM-free logic so unit tests run standalone in < 50ms.
 *
 * 1. `buildPeerLeaderMap(clusterByKey, getMemberRole)`: maps hidden cluster peer adapters
 *    (and `ticket:role` fallbacks) to their active visible `leaderAdapter`.
 * 2. `collapseSharedTargetTrunks(specs)`: merges 2+ single-target orders on the same side
 *    sharing the same target anchor & side color into ONE vertical bracket trunk with a
 *    single target diamond and deduplicated entry dots (saving gutter width and removing ◇◇◇ clutter).
 */
(function (globalScope) {
    'use strict';

    function buildPeerLeaderMap(clusterByKey, getMemberRole) {
        if (!clusterByKey || !clusterByKey.size) return null;
        const map = new Map();
        const roleFn = typeof getMemberRole === 'function'
            ? getMemberRole
            : (b, m) => String((m && m.role) || (b && b.role) || 'pos');
        for (const cb of clusterByKey.values()) {
            if (!cb || !cb.leaderAdapter || !Array.isArray(cb.members)) continue;
            for (const m of cb.members) {
                if (!m || !m.adapter || m.adapter === cb.leaderAdapter) continue;
                map.set(m.adapter, cb.leaderAdapter);
                const mr = roleFn(cb, m);
                map.set(`${m.ticket}:${mr}`, cb.leaderAdapter);
            }
        }
        return map.size ? map : null;
    }

    function resolveClusterLeaderAdapter(ad, ticket, roleKey, ui, peerLeaderMap) {
        if (!ad || !roleKey) return null;
        const isHiddenPeer = Boolean(
            ad._tvClusterHiddenPeer || (ui && ui._tvClusterHiddenAdapters && ui._tvClusterHiddenAdapters.has(ad))
        );
        if (!isHiddenPeer) return null;
        const lead = (peerLeaderMap && (peerLeaderMap.get(ad) || peerLeaderMap.get(`${ticket}:${roleKey}`)))
            || (ui && ui._tvClusterByTicketRole && ui._tvClusterByTicketRole.get(`${ticket}:${roleKey}`)?.leaderAdapter)
            || null;
        return (lead && lead !== ad) ? lead : null;
    }

    function _dedupeEntryDots(dots, tolPx) {
        const sorted = dots.slice().sort((a, b) => a.y - b.y);
        const out = [];
        for (let i = 0; i < sorted.length; i++) {
            const d = sorted[i];
            const prev = out.length ? out[out.length - 1] : null;
            if (prev && Math.abs(d.y - prev.y) <= tolPx) {
                if (d.isDirectEntry && !prev.isDirectEntry) out[out.length - 1] = d;
                continue;
            }
            out.push(d);
        }
        return out;
    }

    function collapseSharedTargetTrunks(specs) {
        if (!Array.isArray(specs) || specs.length < 2) return Array.isArray(specs) ? specs : [];
        const groups = new Map();
        const passthrough = [];
        const refIds = new Map();
        let nextRefId = 1;
        const getRefToken = (dot) => {
            if (dot && dot.targetRef && typeof dot.targetRef === 'object') {
                let id = refIds.get(dot.targetRef);
                if (!id) { id = `r${nextRefId++}`; refIds.set(dot.targetRef, id); }
                return id;
            }
            return `y${Math.round(Number(dot && dot.y || 0) / 3) * 3}`;
        };

        for (let i = 0; i < specs.length; i++) {
            const s = specs[i];
            if (!s || !Array.isArray(s.dots) || s.dots.length !== 2) {
                passthrough.push(s);
                continue;
            }
            const entryDot = s.dots.find(d => d && d.isEntry);
            const targetDot = s.dots.find(d => d && !d.isEntry);
            if (!entryDot || !targetDot || !Number.isFinite(entryDot.y) || !Number.isFinite(targetDot.y)) {
                passthrough.push(s);
                continue;
            }
            const sideTag = s.isLeft ? 'L' : 'R';
            const tTok = getRefToken(targetDot);
            const key = `${sideTag}:${tTok}:${String(targetDot.color || '')}:${String(s.sideColor || '')}`;
            if (!groups.has(key)) groups.set(key, { key, tTok, items: [], targetDot });
            groups.get(key).items.push({ spec: s, entryDot, targetDot });
        }

        const out = passthrough.slice();
        for (const grp of groups.values()) {
            if (grp.items.length < 2) {
                out.push(grp.items[0].spec);
                continue;
            }
            const entryDots = _dedupeEntryDots(grp.items.map(it => it.entryDot), 3);
            const tDot = grp.targetDot;
            const mergedDots = [...entryDots, tDot].sort((a, b) => a.y - b.y);
            const ys = mergedDots.map(d => d.y);
            const rightEdges = [];
            const leftEdges = [];
            let isPrimary = false;
            for (const it of grp.items) {
                if (it.spec.isPrimary) isPrimary = true;
                if (Array.isArray(it.spec.rightEdges)) rightEdges.push(...it.spec.rightEdges);
                if (Array.isArray(it.spec.leftEdges)) leftEdges.push(...it.spec.leftEdges);
            }
            const first = grp.items[0].spec;
            out.push({
                ticket: `trunk:${grp.key}`,
                data: first.data,
                isLeft: first.isLeft,
                isPrimary,
                isTrunk: true,
                memberTickets: grp.items.map(it => String(it.spec.ticket)),
                sideColor: first.sideColor,
                minY: Math.min(...ys),
                maxY: Math.max(...ys),
                dots: mergedDots,
                rightEdges,
                leftEdges,
                sampleMetric: first.sampleMetric,
            });
        }
        return out;
    }

    globalScope.TVRailTrunk = {
        buildPeerLeaderMap,
        resolveClusterLeaderAdapter,
        collapseSharedTargetTrunks,
    };
})(typeof window !== 'undefined' ? window : globalThis);
