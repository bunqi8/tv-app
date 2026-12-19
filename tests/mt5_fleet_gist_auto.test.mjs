import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadGistAuto() {
    const sb = { Map, Array, Object, String, Boolean, Number, Date, RegExp, setTimeout, clearTimeout, AbortSignal: { timeout: (ms) => ({ ms }) } };
    sb.window = sb; sb.globalThis = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/mt5_fleet/gist_auto.js'), 'utf8'), sb);
    return sb.TVMt5FleetGistAuto;
}

test('TVMt5FleetGistAuto filters MT5 Bridge Vault gists and sorts newest-first', async () => {
    const ga = loadGistAuto();
    const fakeClassic = 'ghp_' + 'a'.repeat(24);
    const fakeFine = 'github_pat_' + 'b'.repeat(24);
    assert.equal(ga.looksLikePat(fakeClassic), true);
    assert.equal(ga.looksLikePat(fakeFine), true);
    assert.equal(ga.looksLikePat('short'), false);
    assert.equal(ga.maskGistId('75461d0b85d5db80cead2d8317b33876'), '75461d…3876');

    let seenAuth = '';
    const fakeFetch = async (url, opts) => {
        seenAuth = opts.headers.Authorization;
        assert.equal(url, 'https://api.github.com/gists?per_page=100');
        return {
            ok: true,
            status: 200,
            json: async () => ([
                { id: 'unrelated123', description: 'My notes', updated_at: '2026-12-19T08:00:00Z', files: { 'notes.md': {} } },
                { id: 'older000000000000000000000000001', description: 'MT5 Bridge Vault - Local VM', updated_at: '2026-12-17T08:00:00Z', files: { 'bridge_endpoint.json': {} } },
                { id: 'newest00000000000000000000000002', description: 'MT5 Bridge Vault - Oracle', updated_at: '2026-12-19T08:00:00Z', files: { 'mt5_bridges.json': {} } },
            ])
        };
    };

    const res = await ga.discoverBridgeGists(fakeClassic, fakeFetch);
    assert.equal(seenAuth, `token ${fakeClassic}`);
    assert.equal(res.ok, true);
    assert.equal(res.totalScanned, 3);
    assert.equal(res.gists.length, 2);
    assert.equal(res.gists[0].id, 'newest00000000000000000000000002');
    assert.equal(res.gists[1].id, 'older000000000000000000000000001');
});

test('TVMt5FleetGistAuto handles 401/403 cleanly without throwing', async () => {
    const ga = loadGistAuto();
    const fakeBad = 'ghp_' + 'z'.repeat(24);
    const r401 = await ga.discoverBridgeGists(fakeBad, async () => ({ ok: false, status: 401 }));
    assert.equal(r401.ok, false);
    assert.match(r401.error, /401/);

    const r403 = await ga.discoverBridgeGists(fakeBad, async () => ({ ok: false, status: 403 }));
    assert.equal(r403.ok, false);
    assert.match(r403.error, /403/);
});

test('Fleet Manager Bridges view uses aligned fields, Find Gist, and update-in-place banner', () => {
    const stylesSrc = fs.readFileSync(path.join(ROOT, 'public/features/mt5_fleet/styles.js'), 'utf8');
    assert.ok(stylesSrc.includes('align-items: end;'));
    assert.ok(stylesSrc.includes('.tv-fm-label-row'));
    assert.ok(stylesSrc.includes('.tv-fm-eye-wrap .tv-fm-input { padding-right: 34px; }'));

    const bvSrc = fs.readFileSync(path.join(ROOT, 'public/features/mt5_fleet/bridges_view.js'), 'utf8');
    assert.ok(bvSrc.includes('id="mt5-btn-find-gist"'));
    assert.ok(bvSrc.includes('class="mt5-btn-edit-find-gist'));
    assert.ok(bvSrc.includes('id="mt5-add-update-hint"'));
    assert.ok(bvSrc.includes('Keeps all hosted accounts'));
    assert.ok(bvSrc.includes('id="mt5-master-gist-status"'));

    const bootSrc = fs.readFileSync(path.join(ROOT, 'public/features/mt5_fleet/boot.js'), 'utf8');
    assert.ok(bootSrc.includes('features/mt5_fleet/gist_auto.js?v='));
});

test('TVMt5TunnelGuard stops Gist decrypt spam and explains cloaked HTTP 404 clearly', () => {
    const warns = [];
    const toasts = [];
    const sb = {
        Map, Set, Array, Object, String, Boolean, Number, Date, RegExp, Error, Promise, Math,
        setTimeout, clearTimeout,
        console: { warn: (m) => warns.push(m), log: () => {}, error: () => {} },
        TVNotify: { show: (t) => toasts.push(t) },
    };
    sb.window = sb; sb.globalThis = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/mt5_tunnel_guard.js'), 'utf8'), sb);
    const tg = sb.TVMt5TunnelGuard;

    const ep = { id: 'ep1', name: 'oracle_cloud', url: 'https://example.trycloudflare.com/gw_2026-DEC-18_abc', apiKey: 'old_key_1234', status: 'offline' };
    const e1 = tg.makeDecryptErr(ep);
    assert.equal(ep.status, 'unauthorized');
    assert.equal(ep._offlineReason, 'gist_key_mismatch');
    assert.equal(e1._tgLogged, true);
    assert.match(e1.message, /API key mismatch/i);
    assert.equal(tg.shouldSkipGistDecrypt(ep, false), true);
    assert.equal(tg.shouldSkipGistDecrypt(ep, true), false);

    // Repeat failure with same wrong key must NOT spam warnings or toasts
    tg.makeDecryptErr(ep);
    assert.equal(warns.length, 1);
    assert.equal(toasts.length, 1);

    // Changing API key automatically unblocks Gist sync
    ep.apiKey = 'new_rotated_key_5678';
    assert.equal(tg.shouldSkipGistDecrypt(ep, false), false);

    // Cloaked /gw_ HTTP 404 produces clear shield-expired message and backs off 60s
    const ep2 = { id: 'ep2', name: 'oracle_cloud', url: 'https://example.trycloudflare.com/gw_2026-DEC-18_xyz', apiKey: 'k2' };
    const hErr = tg.makeHttpErr(ep2, 404);
    assert.equal(ep2._offlineReason, 'shield_rejected');
    assert.match(hErr.message, /Cloaked gateway path rejected \(HTTP 404\)/i);
    assert.ok(ep2._nextProbeAt > Date.now() + 50000);
    assert.equal(hErr._tgLogged, true);
});

test('Fleet Manager prevents hover/backdrop flicker and exposes QR/Camera sync in Edit & Add Bridge', () => {
    const uiSrc = fs.readFileSync(path.join(ROOT, 'public/mt5_ui.js'), 'utf8');
    assert.ok(uiSrc.includes("const busy = Boolean(this.editingEndpointId || this.showAddBridgeForm || (modal && modal.querySelector('input:focus, textarea:focus, button:hover')));"));
    assert.ok(!uiSrc.includes('backdrop-filter: blur(4px);'));

    const stylesSrc = fs.readFileSync(path.join(ROOT, 'public/features/mt5_fleet/styles.js'), 'utf8');
    assert.ok(stylesSrc.includes('.tv-fm-btn svg, .tv-fm-tab svg, .tv-fm-eye-btn svg { pointer-events: none; }'));
    assert.ok(stylesSrc.includes('transform: translateZ(0); backface-visibility: hidden;'));
    assert.ok(stylesSrc.includes('.tv-fm-body > * { flex-shrink: 0; }'));
    assert.ok(stylesSrc.includes('flex-shrink: 0; overflow: visible;'));
    assert.ok(stylesSrc.includes('.tv-fm-grid-3 > *, .tv-fm-grid-2 > * { min-width: 0; max-width: 100%; }'));

    const bvSrc = fs.readFileSync(path.join(ROOT, 'public/features/mt5_fleet/bridges_view.js'), 'utf8');
    assert.ok(bvSrc.includes('Sync API Key via QR / Barcode'));
    assert.ok(bvSrc.includes('class="mt5-btn-edit-upload-qr'));
    assert.ok(bvSrc.includes('class="mt5-btn-cam-qr'));

    const gaSrc = fs.readFileSync(path.join(ROOT, 'public/features/mt5_fleet/gist_auto.js'), 'utf8');
    assert.ok(gaSrc.includes('openCameraQrScanner'));
    assert.ok(gaSrc.includes('getUserMedia'));
    assert.ok(gaSrc.includes('pasteFromClip'));
    assert.ok(uiSrc.includes("if (!modal.querySelector('#mt5-in-new-url') && !modal.querySelector('.mt5-ep-edit-container')) return;"));
    assert.ok(uiSrc.includes("modal._tvPasteHandler = onModalPaste;"));
    assert.ok(bvSrc.includes('class="mt5-btn-edit-paste-qr'));
    assert.ok(bvSrc.includes('class="mt5-btn-paste-qr-add'));
});

test('TVMt5FleetUI.bindFleetEnhancements resolves theme and binds gist_auto without ReferenceError', () => {
    let boundTheme = null;
    const sb = {
        Map, Array, Object, String, Boolean, Number, Date, RegExp, Set, Promise, setTimeout, clearTimeout,
        TVMt5FleetStyles: { SVG: { sync: '' }, esc: (v) => String(v || '') },
        TVMt5FleetGistAuto: { bindAutoGistControls: (_m, _c, t) => { boundTheme = t; } },
    };
    sb.window = sb; sb.globalThis = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/mt5_fleet/index.js'), 'utf8'), sb);
    const fakeModal = { querySelector: () => null, querySelectorAll: () => [] };
    const fakeTheme = { primary: '#2962ff', bg: '#fff' };
    const fakeCtx = { getTheme: () => fakeTheme, renderModal: () => {} };
    sb.TVMt5FleetUI.bindFleetEnhancements(fakeCtx, fakeModal);
    assert.equal(boundTheme, fakeTheme);
});
