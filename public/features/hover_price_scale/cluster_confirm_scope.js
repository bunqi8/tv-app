// Cluster confirm scope switcher ('all' vs 'single' member) and partial-failure retry narrowing.
// Pure helpers keep cluster edge cases (mixed side/role defaults, pending-order actionType mapping,
// preview cleanup across member switches, and destructive bar visibility) safe and unit-testable.
(function (globalScope) {
    'use strict';

    function isMixedCluster(bundle) {
        return Boolean(bundle && (bundle.isMixed || bundle.hasMixedRoles));
    }

    function shortTicket(t) {
        const s = String(t || '');
        return s.length > 4 ? s.slice(-4) : s;
    }

    function resolveMemberActionType(baseRole, isPendingOrd) {
        if (baseRole === 'dyn' || baseRole === 'dyn_sl') return 'modify_dyn_sl';
        if (baseRole === 'tp' || baseRole === 'sl') {
            return isPendingOrd ? 'modify_pending_target' : 'modify_target';
        }
        return isPendingOrd ? 'cancel_order' : 'close_position';
    }

    function initScopeFields(bundle, actionType) {
        const mixed = isMixedCluster(bundle);
        const isModify = actionType === 'modify_target' || actionType === 'modify_dyn_sl' || actionType === 'modify_pending_target';
        const defaultScope = (mixed && isModify) ? 'single' : 'all';
        const leaderIdx = Math.max(0, (bundle && Array.isArray(bundle.members))
            ? bundle.members.findIndex((m) => m && String(m.ticket) === String(bundle.leaderTicket))
            : 0);
        return {
            _savedClusterBundle: bundle || null,
            _clusterScope: defaultScope,
            _clusterMemberIdx: leaderIdx >= 0 ? leaderIdx : 0,
            _clusterMixedWarn: mixed,
            clusterBundle: defaultScope === 'all' ? (bundle || null) : null,
        };
    }

    function _clearDataPreview(d, role) {
        if (!d) return;
        if (role === 'tp') { d.pendingTpPrice = null; d.pendingTpCancel = false; }
        else if (role === 'sl') { d.pendingSlPrice = null; d.pendingSlCancel = false; }
        else if (role === 'dyn' || role === 'dyn_sl') { d.pendingDynSlPrice = null; d.pendingDynSlCancel = false; }
    }

    function _setDataPreview(d, role, nextPrice) {
        if (!d || !(nextPrice > 0)) return;
        if (role === 'tp') { d.pendingTpCancel = false; d.pendingTpPrice = nextPrice; }
        else if (role === 'sl') { d.pendingSlCancel = false; d.pendingSlPrice = nextPrice; }
        else if (role === 'dyn' || role === 'dyn_sl') { d.pendingDynSlCancel = false; d.pendingDynSlPrice = nextPrice; }
    }

    function applyScopeSwitch(ui, pending, nextScope, memberIdxOverride = null) {
        const saved = pending && pending._savedClusterBundle;
        if (!pending || !saved || !Array.isArray(saved.members) || !saved.members.length) return false;
        const scope = nextScope === 'single' ? 'single' : 'all';
        const rawIdx = memberIdxOverride != null ? Number(memberIdxOverride) : Number(pending._clusterMemberIdx || 0);
        const idx = Math.max(0, Math.min(saved.members.length - 1, Number.isFinite(rawIdx) ? rawIdx : 0));
        const leaderIdx = Math.max(0, saved.members.findIndex((m) => m && String(m.ticket) === String(saved.leaderTicket)));
        const targetIdx = scope === 'all' ? leaderIdx : idx;
        const mem = saved.members[targetIdx] || saved.members[0];
        if (!mem) return false;

        const role = pending.isTpEdit ? 'tp' : (String(pending.field || '') === 'dyn_sl' ? 'dyn' : (String(pending.field || '') === 'sl' ? 'sl' : 'pos'));
        const prevData = pending.data;
        const nextData = mem.data || null;
        const isPend = Boolean((nextData && nextData.isPendingOrderData) || (scope === 'all' && saved.isPending));
        const subj = (nextData && (nextData.pos || nextData.ord))
            ? (nextData.pos ? nextData.pos : (ui && typeof ui._asPositionLikeForOrd === 'function' ? ui._asPositionLikeForOrd(nextData.ord) : nextData.ord))
            : (mem.pos || pending.fallbackPos);

        if (prevData && prevData !== nextData && (role === 'tp' || role === 'sl' || role === 'dyn')) {
            _clearDataPreview(prevData, role);
        }
        if (nextData && pending.nextPrice > 0 && (role === 'tp' || role === 'sl' || role === 'dyn')) {
            _setDataPreview(nextData, role, pending.nextPrice);
        }

        let prevPrice = Number((subj && (subj.open_price || subj.price)) || 0);
        if (role === 'tp' || role === 'sl') {
            prevPrice = (ui && typeof ui._getEffectiveTargetPrice === 'function' && subj) ? (ui._getEffectiveTargetPrice(subj, role) || 0) : 0;
        } else if (role === 'dyn') {
            const rule = (ui && typeof ui._getDynamicSlRuleForPos === 'function' && subj) ? ui._getDynamicSlRuleForPos(subj) : null;
            prevPrice = rule ? Number(rule.trigger_price || 0) : 0;
        }

        const nextLine = nextData
            ? (role === 'tp' ? nextData.tpLine : (role === 'sl' ? nextData.slLine : (role === 'dyn' ? nextData.dynSlLine : (nextData.posLine || nextData.line))))
            : mem.adapter;

        pending._clusterScope = scope;
        pending._clusterMemberIdx = targetIdx;
        pending.clusterBundle = scope === 'all' ? saved : null;
        pending.ticket = (subj && subj.ticket) || mem.ticket || pending.ticket;
        pending.data = nextData;
        pending.ord = nextData && nextData.ord ? nextData.ord : null;
        pending.fallbackPos = subj || pending.fallbackPos;
        pending.lineObj = nextLine || pending.lineObj;
        pending.prevPrice = prevPrice;
        pending.actionType = resolveMemberActionType(role, isPend);
        pending.status = 'idle';
        pending.statusText = '';
        return true;
    }

    function buildScopeToggleHtml(pending, opts = {}) {
        const saved = pending && pending._savedClusterBundle;
        if (!saved || !Array.isArray(saved.members) || saved.members.length < 2) return '';
        const isDark = Boolean(opts.isDark);
        const accent = opts.accent || '#2962ff';
        const scope = pending._clusterScope === 'single' ? 'single' : 'all';
        const activeBg = isDark ? 'rgba(255,255,255,0.14)' : 'rgba(19,23,34,0.09)';
        const muted = isDark ? '#94a3b8' : '#64748b';
        const brd = isDark ? 'rgba(255,255,255,0.16)' : 'rgba(19,23,34,0.14)';
        const idx = Math.max(0, Math.min(saved.members.length - 1, Number(pending._clusterMemberIdx || 0)));
        const curMem = saved.members[idx] || saved.members[0];
        const curTag = `#${shortTicket(curMem && curMem.ticket)}`;
        const btnBase = 'height:17px;padding:0 5px;border:none;font-size:9.5px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;white-space:nowrap;line-height:1;';
        const allStyle = `${btnBase}background:${scope === 'all' ? activeBg : 'transparent'};color:${scope === 'all' ? accent : muted};`;
        const oneStyle = `${btnBase}border-left:1px solid ${brd};background:${scope === 'single' ? activeBg : 'transparent'};color:${scope === 'single' ? accent : muted};`;
        const mixedChip = pending._clusterMixedWarn
            ? `<span title="Mixed side/role cluster — defaulted to single order for safety" style="font-size:9px;font-weight:800;color:#d97706;padding:0 3px;">MIX</span>`
            : '';
        let pickHtml = '';
        if (scope === 'single') {
            const optsHtml = saved.members.map((m, i) => `<option value="${i}"${i === idx ? ' selected' : ''}>#${shortTicket(m && m.ticket)}</option>`).join('');
            pickHtml = `<select id="tv-cluster-scope-pick" title="Choose which order to update" style="height:17px;border:none;border-left:1px solid ${brd};background:${isDark ? '#1e222d' : '#fff'};color:${isDark ? '#e2e8f0' : '#0f172a'};font-size:9.5px;font-weight:700;padding:0 2px;cursor:pointer;outline:none;">${optsHtml}</select>`;
        }
        return `<span class="tv-cluster-scope-wrap" style="display:inline-flex;align-items:center;border:1px solid ${brd};border-radius:4px;overflow:hidden;margin:0 3px;flex-shrink:0;">${mixedChip}<button type="button" data-cscope="all" title="Apply to all ${saved.members.length} orders in this cluster" style="${allStyle}">All &times;${saved.members.length}</button><button type="button" data-cscope="single" title="Apply to only 1 selected order (${curTag})" style="${oneStyle}">Only</button>${pickHtml}</span>`;
    }

    function wireScopeToggleEvents(ui, bar, pending) {
        if (!bar || !pending || !pending._savedClusterBundle) return;
        const rerun = () => {
            if (ui && typeof ui._renderTargetConfirmBar === 'function') ui._renderTargetConfirmBar();
            if (ui && typeof ui._refreshOrderGroupHighlight === 'function') ui._refreshOrderGroupHighlight();
        };
        const btnAll = typeof bar.querySelector === 'function' ? bar.querySelector('[data-cscope="all"]') : null;
        const btnOne = typeof bar.querySelector === 'function' ? bar.querySelector('[data-cscope="single"]') : null;
        const sel = typeof bar.querySelector === 'function' ? bar.querySelector('#tv-cluster-scope-pick') : null;
        if (btnAll) {
            btnAll.onclick = (ev) => {
                if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                if (applyScopeSwitch(ui, pending, 'all')) rerun();
            };
        }
        if (btnOne) {
            btnOne.onclick = (ev) => {
                if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                if (applyScopeSwitch(ui, pending, 'single')) rerun();
            };
        }
        if (sel) {
            sel.onchange = (ev) => {
                if (ev) ev.stopPropagation();
                if (applyScopeSwitch(ui, pending, 'single', Number(sel.value))) rerun();
            };
        }
    }

    function narrowFailedBundle(bundle, settled) {
        let okCount = 0;
        const failMsgs = [];
        const failedMembers = [];
        const members = (bundle && Array.isArray(bundle.members)) ? bundle.members : [];
        for (let idx = 0; idx < settled.length; idx++) {
            const r = settled[idx];
            const mem = members[idx];
            const tStr = mem && mem.ticket ? `#${shortTicket(mem.ticket)}` : 'order';
            if (r.status === 'fulfilled') {
                const v = r.value;
                if (v && v.success === false) {
                    failMsgs.push(`${tStr}: ${v.error || v.message || 'rejected'}`);
                    if (mem) failedMembers.push(mem);
                } else {
                    okCount++;
                }
            } else {
                failMsgs.push(`${tStr}: ${(r.reason && r.reason.message) || r.reason || 'failed'}`);
                if (mem) failedMembers.push(mem);
            }
        }
        const retryBundle = (failedMembers.length > 0 && failedMembers.length < members.length)
            ? { ...bundle, members: failedMembers, count: failedMembers.length }
            : bundle;
        return { okCount, failMsgs, failedMembers, retryBundle };
    }

    globalScope.TVClusterConfirmScope = {
        isMixedCluster,
        resolveMemberActionType,
        initScopeFields,
        applyScopeSwitch,
        buildScopeToggleHtml,
        wireScopeToggleEvents,
        narrowFailedBundle,
    };
})(typeof window !== 'undefined' ? window : globalThis);
