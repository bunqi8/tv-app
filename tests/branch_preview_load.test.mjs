import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

test('branch_switcher eagerly fetches previews.json at init without waiting for manual page reload', async () => {
    const code = fs.readFileSync(new URL('../public/features/branch_switcher.js', import.meta.url), 'utf8');
    let fetchCalls = 0;
    let monRenders = 0;
    const mockPreviews = [
        { branch: 'dev', slug: 'dev', short_sha: '029ef25' },
        { branch: 'feat/memory-diagnostics', slug: 'feat-memory-diagnostics', short_sha: '404aeae' }
    ];
    const windowObj = {
        TV_APP_BASE: 'https://bunqi8.github.io/tv-app/previews/dev/',
        TV_APP_PREVIEW: 'dev',
        TVCommitStatus: { isPopoverOpen: true, render() { monRenders++; } },
        location: { href: 'https://bunqi8.github.io/', search: '' },
        localStorage: { getItem: () => '', setItem() {}, removeItem() {} },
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
        fetch: async (url) => {
            if (String(url).includes('previews.json')) {
                fetchCalls++;
                return { ok: true, json: async () => mockPreviews };
            }
            return { ok: false };
        },
        setTimeout: (fn) => { fn(); return 1; },
        clearTimeout() {},
        Date
    });

    vm.runInContext(code, ctx);
    await new Promise(r => setTimeout(r, 15));

    assert.ok(fetchCalls >= 1, 'should fetch previews.json on module init');
    assert.equal(windowObj.TVBranchSwitcher.previews.length, 2);
    assert.ok(monRenders >= 2, 'should re-render monitor after previews resolve');
});

test('build_status fires fetchPreviews concurrently when opening popover instead of blocking behind remote APIs', () => {
    const src = fs.readFileSync(new URL('../public/build_status.js', import.meta.url), 'utf8');
    const toggleIdx = src.indexOf('togglePopover() {');
    const refreshIdx = src.indexOf('async refresh(');
    const toggleBody = src.slice(toggleIdx, refreshIdx);
    const fetchIdx = toggleBody.indexOf('fetchPreviews(true)');
    const callRefreshIdx = toggleBody.indexOf('this.refresh(');
    assert.ok(fetchIdx !== -1 && callRefreshIdx !== -1 && fetchIdx < callRefreshIdx, 'togglePopover must start fetchPreviews before refresh');
    assert.match(src, /_tvDeferredRenderBound/, 'renderPopover must re-render on blur if deferred while select/input focused');
});
