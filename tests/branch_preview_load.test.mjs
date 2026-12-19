import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

test('branch_switcher hydrates cached previews immediately, fetches previews.json at init, and keeps existing list on failed fetch', async () => {
    const code = fs.readFileSync(new URL('../public/features/branch_switcher.js', import.meta.url), 'utf8');
    let fetchCalls = 0;
    let failMode = false;
    let monRenders = 0;
    const store = {
        tv_branch_previews_cache_v1: JSON.stringify([
            { branch: 'dev', slug: 'dev', short_sha: '029ef25' }
        ])
    };
    const mockPreviews = [
        { branch: 'dev', slug: 'dev', short_sha: '029ef25' },
        { branch: 'feat/memory-diagnostics', slug: 'feat-memory-diagnostics', short_sha: 'f0f22f0' }
    ];
    const windowObj = {
        TV_APP_BASE: 'https://bunqi8.github.io/tv-app/previews/dev/',
        TV_APP_PREVIEW: 'dev',
        TVCommitStatus: { isPopoverOpen: true, render() { monRenders++; } },
        location: { href: 'https://bunqi8.github.io/', search: '' },
        localStorage: {
            getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : ''),
            setItem: (k, v) => { store[k] = String(v); },
            removeItem: (k) => { delete store[k]; }
        },
        sessionStorage: { getItem: () => '', setItem() {}, removeItem() {} }
    };
    windowObj.window = windowObj;
    const ctx = vm.createContext({
        window: windowObj,
        document: { getElementById: () => null, querySelectorAll: () => [] },
        localStorage: windowObj.localStorage,
        sessionStorage: windowObj.sessionStorage,
        URL,
        URLSearchParams,
        AbortSignal,
        fetch: async (url) => {
            if (String(url).includes('previews.json')) {
                fetchCalls++;
                if (failMode) return { ok: false, status: 500 };
                return { ok: true, json: async () => mockPreviews };
            }
            return { ok: false };
        },
        setTimeout: (fn) => { fn(); return 1; },
        clearTimeout() {},
        Date
    });

    vm.runInContext(code, ctx);
    // Hydrated synchronously from localStorage before fetch completes
    assert.equal(windowObj.TVBranchSwitcher.previews.length, 1);

    await new Promise(r => setTimeout(r, 15));
    assert.ok(fetchCalls >= 1, 'should fetch previews.json on module init');
    assert.equal(windowObj.TVBranchSwitcher.previews.length, 2);
    assert.ok(monRenders >= 2, 'should re-render monitor after previews resolve');

    // Failed forced refresh must NEVER wipe out previously fetched previews
    failMode = true;
    await windowObj.TVBranchSwitcher.fetchPreviews(true);
    assert.equal(windowObj.TVBranchSwitcher.previews.length, 2);
});

test('build_status starts fetchPreviews concurrently and guards Checking... with timeouts', () => {
    const src = fs.readFileSync(new URL('../public/build_status.js', import.meta.url), 'utf8');
    const toggleIdx = src.indexOf('togglePopover() {');
    const refreshIdx = src.indexOf('async refresh(');
    const toggleBody = src.slice(toggleIdx, refreshIdx);
    const fetchIdx = toggleBody.indexOf('fetchPreviews(true)');
    const callRefreshIdx = toggleBody.indexOf('this.refresh(');
    assert.ok(fetchIdx !== -1 && callRefreshIdx !== -1 && fetchIdx < callRefreshIdx, 'togglePopover must start fetchPreviews before refresh');
    assert.match(src, /_tvDeferredRenderBound/, 'renderPopover must re-render on blur if deferred while select/input focused');
    assert.match(src, /stuckGuard/, 'refresh must include a stuck Checking watchdog timeout');
    assert.match(src, /AbortSignal\.timeout\(7000\)/, 'GitHub status fetches must have AbortSignal.timeout');
});

test('build_status keeps ticking on visible tabs (even with DevTools focus), polls free build_info.json, and uses 25s deploy TTL', () => {
    const src = fs.readFileSync(new URL('../public/build_status.js', import.meta.url), 'utf8');
    const fnMatch = src.match(/_isWindowFocusedAndVisible\(\)\s*\{[\s\S]*?\n        \}/);
    assert.ok(fnMatch, '_isWindowFocusedAndVisible defined');
    const sbHidden = { document: { hidden: true, visibilityState: 'hidden', hasFocus: () => false } };
    const sbVisBlur = { document: { hidden: false, visibilityState: 'visible', hasFocus: () => false } };
    assert.equal(vm.runInNewContext(`({ ${fnMatch[0]} })._isWindowFocusedAndVisible()`, sbHidden), false);
    assert.equal(vm.runInNewContext(`({ ${fnMatch[0]} })._isWindowFocusedAndVisible()`, sbVisBlur), true);
    assert.match(src, /checkRemote:\s*false,\s*force:\s*false/, 'must poll free static build_info.json on visible tabs even when focusedSec=0');
    assert.match(src, /force:\s*Boolean\(isProg && needRemote\)/, 'must bypass stale cache on 30s tick while deploy is in progress');
    const bsSrc = fs.readFileSync(new URL('../public/features/branch_switcher.js', import.meta.url), 'utf8');
    assert.match(bsSrc, /isProg \? 25000 : 45000/, 'branch_switcher must shrink shared cache TTL during active deploys');
});
