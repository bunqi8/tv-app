import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadMod() {
    const ctx = { console, Math, Number, String, Boolean, Array, Object, Set, Map, Date };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    const full = path.join(REPO, 'public/features/hover_price_scale/cluster_confirm_scope.js');
    vm.runInContext(fs.readFileSync(full, 'utf8'), ctx, { filename: 'cluster_confirm_scope.js' });
    return ctx.TVClusterConfirmScope;
}

function mkBundle(overrides = {}) {
    const d1 = { pos: { ticket: '1001', open_price: 3599, tp: 3552, sl: 0 }, tpLine: { id: 'l1' }, pendingTpPrice: 3540 };
    const d2 = { isPendingOrderData: true, ord: { ticket: '2002', price: 3605, tp: 3552, sl: 0 }, tpLine: { id: 'l2' } };
    const d3 = { pos: { ticket: '3003', open_price: 3606, tp: 3550, sl: 0 }, tpLine: { id: 'l3' } };
    return {
        leaderTicket: '1001',
        count: 3,
        isMixed: false,
        hasMixedRoles: false,
        members: [
            { ticket: '1001', data: d1, pos: d1.pos, adapter: d1.tpLine },
            { ticket: '2002', data: d2, pos: d2.ord, adapter: d2.tpLine },
            { ticket: '3003', data: d3, pos: d3.pos, adapter: d3.tpLine },
        ],
        ...overrides,
    };
}

test('initScopeFields defaults pure clusters to all and mixed modify clusters to single for safety', () => {
    const mod = loadMod();
    const pureMod = mod.initScopeFields(mkBundle(), 'modify_target');
    assert.equal(pureMod._clusterScope, 'all');
    assert.ok(pureMod.clusterBundle);

    const mixedMod = mod.initScopeFields(mkBundle({ isMixed: true }), 'modify_target');
    assert.equal(mixedMod._clusterScope, 'single');
    assert.equal(mixedMod.clusterBundle, null);
    assert.equal(mixedMod._clusterMixedWarn, true);

    const mixedRolesMod = mod.initScopeFields(mkBundle({ hasMixedRoles: true }), 'modify_dyn_sl');
    assert.equal(mixedRolesMod._clusterScope, 'single');
    assert.equal(mixedRolesMod.clusterBundle, null);

    const mixedClose = mod.initScopeFields(mkBundle({ isMixed: true }), 'close_position');
    assert.equal(mixedClose._clusterScope, 'all', 'explicit close keeps bulk toggle default');
    assert.ok(mixedClose.clusterBundle);
});

test('applyScopeSwitch moves preview flags, updates actionType for pending members, and restores leader on all', () => {
    const mod = loadMod();
    const bundle = mkBundle();
    const ui = {
        _asPositionLikeForOrd: (o) => ({ ...o, open_price: o.price }),
        _getEffectiveTargetPrice: (p, r) => Number(p[r] || 0),
        _getDynamicSlRuleForPos: () => null,
    };
    const pending = {
        ...mod.initScopeFields(bundle, 'modify_target'),
        actionType: 'modify_target',
        isTpEdit: true,
        field: 'tp',
        ticket: '1001',
        data: bundle.members[0].data,
        fallbackPos: bundle.members[0].pos,
        lineObj: bundle.members[0].adapter,
        prevPrice: 3552,
        nextPrice: 3540,
    };

    // Switch to single, pick pending member index 1 (#2002)
    assert.equal(mod.applyScopeSwitch(ui, pending, 'single', 1), true);
    assert.equal(pending.clusterBundle, null);
    assert.equal(pending.ticket, '2002');
    assert.equal(pending.actionType, 'modify_pending_target');
    assert.equal(bundle.members[0].data.pendingTpPrice, null, 'old leader preview cleared');
    assert.equal(bundle.members[1].data.pendingTpPrice, 3540, 'selected pending member preview set');

    // Switch back to all -> restores leader #1001 and bundle
    assert.equal(mod.applyScopeSwitch(ui, pending, 'all'), true);
    assert.equal(pending.clusterBundle, bundle);
    assert.equal(pending.ticket, '1001');
    assert.equal(pending.actionType, 'modify_target');
    assert.equal(bundle.members[1].data.pendingTpPrice, null);
    assert.equal(bundle.members[0].data.pendingTpPrice, 3540);
});

test('narrowFailedBundle keeps only failed members for safe partial retry and toggle HTML stays compact', () => {
    const mod = loadMod();
    const bundle = mkBundle();
    const res = mod.narrowFailedBundle(bundle, [
        { status: 'fulfilled', value: { success: true } },
        { status: 'fulfilled', value: { success: false, error: 'Invalid stops' } },
        { status: 'rejected', reason: new Error('Timeout') },
    ]);
    assert.equal(res.okCount, 1);
    assert.equal(res.failMsgs.length, 2);
    assert.equal(res.retryBundle.count, 2);
    assert.deepEqual([...res.retryBundle.members.map((m) => m.ticket)], ['2002', '3003']);

    const pendingSingle = { ...mod.initScopeFields(mkBundle({ isMixed: true }), 'modify_target'), _clusterMemberIdx: 1 };
    const html = mod.buildScopeToggleHtml(pendingSingle, { isDark: false, accent: '#089981' });
    assert.match(html, /MIX/);
    assert.match(html, /data-cscope="all"/);
    assert.match(html, /data-cscope="single"/);
    assert.match(html, /id="tv-cluster-scope-pick"/);
    assert.match(html, /#2002/);
});

test('collectRailSpecs links hidden cluster peer orders to shared leader TP and cluster drags keep ×N bundle active', () => {
    const hps = fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale.js'), 'utf8');
    assert.match(hps, /const cb = ui\._tvClusterByTicketRole && ui\._tvClusterByTicketRole\.get\(`\$\{ticket\}:\$\{roleKey\}`\);/);
    assert.match(hps, /const tm = safeMetrics\(data\.tpLine, 'tp'\);/);
    assert.match(hps, /ui\._targetDragCluster/);

    const tui = fs.readFileSync(path.join(REPO, 'public/trade_ui.js'), 'utf8');
    assert.match(tui, /isTargetCluster && b\.count >= 2 && !b\.hasMixedRoles/);
    assert.match(tui, /this\._targetDragCluster = \{ ticket: String\(curPos\.ticket\), role: dragRole, lineObj, bundle: dBundle \};/);
    assert.match(tui, /const tdcBundle = \(tdc && tdc\.bundle && String\(tdc\.ticket\) === String\(t\) && tdc\.role === normR\) \? tdc\.bundle : null;/);
});
