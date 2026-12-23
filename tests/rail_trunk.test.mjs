import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadRailTrunk() {
    const ctx = { Math, Number, String, Boolean, Array, Object, Set, Map };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(
        fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale/rail_trunk.js'), 'utf8'),
        ctx,
        { filename: 'rail_trunk.js' }
    );
    return ctx.TVRailTrunk;
}

function loadHpsSnippets() {
    const hps = fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale.js'), 'utf8');
    const rolePrio = hps.slice(
        hps.indexOf('    const CLUSTER_ROLE_PRIORITY ='),
        hps.indexOf('    function _getMemberRole(')
    );
    const buildStart = hps.indexOf('    function buildEntryClusters(ui, rawItems, expandedKey) {');
    const buildEnd = hps.indexOf('\n    async function _executeSingleClusterMemberClose(', buildStart);
    const metaStart = hps.indexOf('    function _getClusterRoleMeta(ui, bundle, mem, dec) {');
    const metaEnd = hps.indexOf('\n    function _removeSingleClusterMember(', metaStart);
    const collectStart = hps.indexOf('    function collectRailSpecs(ui, entries, primaryTicket) {');
    const collectEnd = hps.indexOf('\n    function assignRailLanes(', collectStart);
    assert.ok(buildStart > 0 && buildEnd > buildStart, 'buildEntryClusters slice');
    assert.ok(metaStart > 0 && metaEnd > metaStart, '_getClusterRoleMeta slice');
    assert.ok(collectStart > 0 && collectEnd > collectStart, 'collectRailSpecs slice');

    const ctx = {
        Math, Number, String, Boolean, Array, Object, Set, Map,
        _getMemberRole: (b, m) => String((m && m.role) || (b && b.role) || 'pos'),
        _getMemberTargetPrice: (ui, p, d, r) => Number((p && p[r]) || 0),
        _getLivePosPnl: (ui, p) => Number((p && p.pnl) || 0),
        _computeClusterStats: (ui, members, primaryRole) => {
            const roles = [...new Set(members.map(m => m.role))];
            return { roles, hasMixedRoles: roles.length > 1, isPending: false, mixedMeta: null };
        },
        _resolveClusterAccent: (r) => r === 'tp' ? '#089981' : '#f23645',
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(
        fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale/rail_trunk.js'), 'utf8'),
        ctx,
        { filename: 'rail_trunk.js' }
    );
    vm.runInContext(
        `${rolePrio}\n${hps.slice(buildStart, buildEnd)}\n${hps.slice(metaStart, metaEnd)}\n${hps.slice(collectStart, collectEnd)}\nglobalThis.__fn = { buildEntryClusters, _getClusterRoleMeta, collectRailSpecs };`,
        ctx
    );
    return ctx.__fn;
}

test('buildEntryClusters never merges pos with tp or sl, while still merging SL·Dyn and same-role clusters', () => {
    const { buildEntryClusters } = loadHpsSnippets();
    const posAd = { id: 'p9264' };
    const tp1 = { id: 't829' };
    const tp2 = { id: 't264' };
    const tp3 = { id: 't982' };
    const slAd = { id: 'sl1' };
    const dynAd = { id: 'dyn1' };
    const rawItems = [
        // Entry at y=436 is within 6px of ×3 TP at y=430 (exact SS2 zoomed-out scenario).
        { ticket: '9264', role: 'pos', adapter: posAd, y: 436, isLeftSide: false, isBuy: false, pos: { lots: 0.01, open_price: 3599.3 }, data: {} },
        { ticket: '829', role: 'tp', adapter: tp1, y: 430, isLeftSide: false, isBuy: false, pos: { lots: 0.01, open_price: 3606.3 }, data: {} },
        { ticket: '264', role: 'tp', adapter: tp2, y: 430, isLeftSide: false, isBuy: false, pos: { lots: 0.01, open_price: 3599.3 }, data: {} },
        { ticket: '982', role: 'tp', adapter: tp3, y: 430, isLeftSide: false, isBuy: false, pos: { lots: 0.01, open_price: 3574.1 }, data: {} },
        { ticket: '111', role: 'sl', adapter: slAd, y: 200, isLeftSide: false, isBuy: false, pos: { lots: 0.01, open_price: 3599.3 }, data: {} },
        { ticket: '111', role: 'dyn', adapter: dynAd, y: 205, isLeftSide: false, isBuy: false, pos: { lots: 0.01, open_price: 3599.3 }, data: {} },
    ];
    const res = buildEntryClusters({}, rawItems, null);
    assert.equal(res.hiddenAdapters.has(posAd), false, 'pos pill must NEVER be merged with TP');
    assert.equal(res.byKey.size, 2, 'creates separate TP×3 cluster and SL·Dyn stop pair');
    const rolesSeen = [...res.byKey.values()].map(b => b.roles.join('+')).sort();
    assert.deepEqual(rolesSeen, ['sl+dyn', 'tp']);
    assert.equal(res.byTicketRole.has('982:tp'), true);
    assert.equal(res.byTicketRole.has('9264:pos'), false);
});

test('collectRailSpecs resolves hidden entry inside pos+pos cluster and collapses all 3 SELL legs into 1 trunk', () => {
    const { collectRailSpecs } = loadHpsSnippets();
    const buyPos = { getPrice: () => 3613.5, _tvGroupOpacity: 1, _tvClusterHiddenPeer: false };
    const sellTopHidden = { getPrice: () => 3606.3, _tvGroupOpacity: 0, _tvClusterHiddenPeer: true };
    const sellMid = { getPrice: () => 3599.3, _tvGroupOpacity: 0.68, _tvClusterHiddenPeer: false };
    const sellBot = { getPrice: () => 3574.1, _tvGroupOpacity: 0.68, _tvClusterHiddenPeer: false };
    const tpTop = { getPrice: () => 3591.4, _tvGroupOpacity: 1, _tvClusterHiddenPeer: false };
    const tpMid = { getPrice: () => 3591.4, _tvGroupOpacity: 0, _tvClusterHiddenPeer: true };
    const tpBot = { getPrice: () => 3591.4, _tvGroupOpacity: 0, _tvClusterHiddenPeer: true };
    const yMap = new Map([
        [buyPos, 220], [sellTopHidden, 232], [sellMid, 340], [sellBot, 600],
        [tpTop, 430], [tpMid, 430], [tpBot, 430],
    ]);
    const posBundle = {
        role: 'pos', leaderTicket: '266', leaderAdapter: buyPos,
        members: [{ ticket: '266', role: 'pos', adapter: buyPos }, { ticket: '829', role: 'pos', adapter: sellTopHidden }],
    };
    const tpBundle = {
        role: 'tp', leaderTicket: '829', leaderAdapter: tpTop,
        members: [
            { ticket: '829', role: 'tp', adapter: tpTop },
            { ticket: '264', role: 'tp', adapter: tpMid },
            { ticket: '982', role: 'tp', adapter: tpBot },
        ],
    };
    const ui = {
        _tvClusterByKey: new Map([['R:pos', posBundle], ['R:tp', tpBundle]]),
        _tvClusterByTicketRole: new Map([['266:pos', posBundle], ['829:tp', tpBundle]]),
        _tvClusterHiddenAdapters: new Set([sellTopHidden, tpMid, tpBot]),
        _getLineCanvasHitMetrics: (ad) => ({ y: yMap.get(ad), pane: { height: () => 800 }, cache: { left: 950, right: 1160 } }),
    };
    const entries = [
        ['266', { pos: { type: 'BUY' }, posLine: buyPos }],
        ['829', { pos: { type: 'SELL' }, posLine: sellTopHidden, tpLine: tpTop }],
        ['264', { pos: { type: 'SELL' }, posLine: sellMid, tpLine: tpMid }],
        ['982', { pos: { type: 'SELL' }, posLine: sellBot, tpLine: tpBot }],
    ];
    const specs = collectRailSpecs(ui, entries, null);
    assert.equal(specs.length, 1);
    assert.equal(specs[0].isTrunk, true);
    assert.deepEqual([...specs[0].dots.filter(d => d.isEntry).map(d => d.y)], [220, 340, 600]);
    assert.deepEqual([...specs[0].dots.filter(d => !d.isEntry).map(d => d.y)], [430]);
});

test('collapseSharedTargetTrunks keeps opposite sides and multi-target orders separate, and dedupes close entries', () => {
    const rt = loadRailTrunk();
    const sharedTp = { id: 'tp' };
    const slRef = { id: 'sl' };
    const specs = [
        { ticket: '1', isLeft: false, sideColor: '#f23645', isPrimary: false, rightEdges: [100], leftEdges: [50], dots: [{ y: 200, isEntry: true, isDirectEntry: false, color: '#f23645' }, { y: 400, isEntry: false, targetRef: sharedTp, color: '#089981' }] },
        { ticket: '2', isLeft: false, sideColor: '#f23645', isPrimary: true, rightEdges: [100], leftEdges: [50], dots: [{ y: 202, isEntry: true, isDirectEntry: true, color: '#f23645' }, { y: 400, isEntry: false, targetRef: sharedTp, color: '#089981' }] },
        { ticket: '3', isLeft: false, sideColor: '#2962ff', isPrimary: false, rightEdges: [100], leftEdges: [50], dots: [{ y: 500, isEntry: true, isDirectEntry: true, color: '#2962ff' }, { y: 400, isEntry: false, targetRef: sharedTp, color: '#089981' }] },
        { ticket: '4', isLeft: false, sideColor: '#f23645', isPrimary: false, rightEdges: [100], leftEdges: [50], dots: [{ y: 150, isEntry: true, isDirectEntry: true, color: '#f23645' }, { y: 400, isEntry: false, targetRef: sharedTp, color: '#089981' }, { y: 100, isEntry: false, targetRef: slRef, color: '#f97316' }] },
    ];
    const out = rt.collapseSharedTargetTrunks(specs);
    assert.equal(out.length, 3, 'multi-target #4 stays separate, BUY #3 stays separate, SELL #1+#2 collapse');
    const trunk = out.find(s => s.isTrunk);
    assert.ok(trunk && trunk.isPrimary);
    assert.equal(trunk.dots.filter(d => d.isEntry).length, 1, 'close entry dots within 3px dedupe');
    assert.equal(trunk.dots.find(d => d.isEntry).y, 202, 'keeps direct entry dot over indirect');
});

test('_getClusterRoleMeta colors negative TP P&L red instead of green', () => {
    const { _getClusterRoleMeta } = loadHpsSnippets();
    const ui = {
        _estimatePositionPnlAtPrice: (p) => p.est,
        _getCurrencySymbol: () => '$',
    };
    const posWin = { ticket: '8829', tp: 3591.44, est: 14.89 };
    const posLoss = { ticket: '3982', tp: 3591.44, est: -17.29 };
    const winMeta = _getClusterRoleMeta(ui, { role: 'tp', hasMixedRoles: false }, { role: 'tp', pos: posWin, data: { pos: posWin } }, 2);
    const lossMeta = _getClusterRoleMeta(ui, { role: 'tp', hasMixedRoles: false }, { role: 'tp', pos: posLoss, data: { pos: posLoss } }, 2);
    assert.equal(winMeta.valCol, '#089981');
    assert.equal(winMeta.val, '+$14.89');
    assert.equal(lossMeta.valCol, '#f23645', 'underwater TP leg must render red');
    assert.equal(lossMeta.val, '-$17.29');
});

test('hover autoCluster resolves directly by hoveredLineAdapter so dual-cluster tickets open the right badge', () => {
    const hps = fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale.js'), 'utf8');
    assert.match(hps, /let autoCluster = \(hovAd && ui\._tvClusterByAdapter && ui\._tvClusterByAdapter\.get\(hovAd\)\) \|\| null;/);
    assert.match(hps, /if \(!actClusterSel\) return false;/);
});
