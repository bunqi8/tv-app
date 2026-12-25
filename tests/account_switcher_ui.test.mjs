import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function mkEl(tag = 'div', cls = '') {
    const classes = new Set(cls ? cls.split(/\s+/).filter(Boolean) : []);
    const attrs = new Map();
    const el = {
        tagName: tag.toUpperCase(),
        id: '',
        _className: cls,
        style: {},
        dataset: {},
        value: '',
        textContent: '',
        title: '',
        children: [],
        parentNode: null,
        _innerHTML: '',
        classList: {
            add: (...cs) => cs.forEach((c) => classes.add(c)),
            remove: (...cs) => cs.forEach((c) => classes.delete(c)),
            contains: (c) => classes.has(c),
            toggle: (c, force) => {
                const on = force !== undefined ? Boolean(force) : !classes.has(c);
                if (on) classes.add(c); else classes.delete(c);
                return on;
            }
        },
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.get(k) || null; },
        appendChild(c) {
            if (c.parentNode) c.parentNode.children = c.parentNode.children.filter((x) => x !== c);
            c.parentNode = el;
            el.children.push(c);
            return c;
        },
        insertBefore(c, ref) {
            if (c.parentNode) c.parentNode.children = c.parentNode.children.filter((x) => x !== c);
            c.parentNode = el;
            const i = ref ? el.children.indexOf(ref) : -1;
            if (i >= 0) el.children.splice(i, 0, c);
            else el.children.push(c);
            return c;
        },
        remove() {
            if (el.parentNode) el.parentNode.children = el.parentNode.children.filter((x) => x !== el);
            el.parentNode = null;
        },
        querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
        querySelectorAll(sel) {
            const parts = sel.split(',').map((s) => s.trim());
            const out = [];
            const walk = (n) => {
                for (const ch of n.children) {
                    if (parts.some((p) => matchSimple(ch, p))) out.push(ch);
                    walk(ch);
                }
            };
            walk(el);
            return out;
        }
    };
    Object.defineProperty(el, 'nextSibling', {
        get() {
            if (!el.parentNode) return null;
            const i = el.parentNode.children.indexOf(el);
            return i >= 0 ? (el.parentNode.children[i + 1] || null) : null;
        }
    });
    Object.defineProperty(el, 'className', {
        get: () => el._className,
        set(v) {
            el._className = String(v || '');
            classes.clear();
            el._className.split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
        }
    });
    Object.defineProperty(el, 'firstChild', { get: () => el.children[0] || null });
    Object.defineProperty(el, 'innerHTML', {
        get: () => el._innerHTML,
        set(html) {
            el._innerHTML = html;
            if (html.includes('tv-asw-search')) {
                const inp = mkEl('input', 'tv-asw-search');
                const clr = mkEl('button', 'tv-asw-search-clr');
                const tabsWrap = mkEl('div', 'tv-asw-tabs');
                const tabRe = /data-filter="([^"]+)"[^>]*>([^<]+)</g;
                let m;
                while ((m = tabRe.exec(html))) {
                    const tb = mkEl('button', `tv-asw-tab ${m[1] === 'all' ? 'is-active' : ''}`);
                    tb.dataset.filter = m[1];
                    tb.textContent = m[2];
                    tabsWrap.appendChild(tb);
                }
                el.children = [inp, clr, tabsWrap];
                el.children.forEach((c) => { c.parentNode = el; });
            }
        }
    });
    return el;
}

function matchSimple(el, sel) {
    if (sel.startsWith('#')) return el.id === sel.slice(1);
    const clsMatches = sel.match(/\.[a-zA-Z0-9_-]+/g) || [];
    const attrMatches = sel.match(/\[data-[a-zA-Z0-9_-]+(?:="[^"]*")?\]/g) || [];
    if (clsMatches.some((c) => !el.classList.contains(c.slice(1)))) return false;
    for (const a of attrMatches) {
        const inner = a.slice(1, -1);
        const [k, v] = inner.split('=');
        const key = k.replace(/^data-/, '');
        if (v !== undefined) {
            if (el.dataset[key] !== v.slice(1, -1)) return false;
        } else if (el.getAttribute(k) == null && el.dataset[key] == null) {
            return false;
        }
    }
    return clsMatches.length > 0 || attrMatches.length > 0;
}

test('TVAccountSwitcherUI scales cleanly to 100 Paper + 100 MT5 accounts with collapse, search, and filter pills', () => {
    const src = fs.readFileSync(new URL('../public/features/account_switcher_ui.js', import.meta.url), 'utf8');
    assert.equal(/localStorage\.setItem/.test(src), false, 'Zero localStorage churn');

    const head = mkEl('head');
    const doc = {
        head,
        createElement: (t) => mkEl(t),
        getElementById: (id) => head.children.find((c) => c.id === id) || null
    };
    const ctx = {
        console, Date, Math, Map, Set, Array, Object, Number, String, Boolean, RegExp,
        document: doc,
        setTimeout: () => 0,
        matchMedia: () => ({ matches: false })
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(src, ctx, { filename: 'account_switcher_ui.js' });

    const pop = mkEl('div');
    const hdr = mkEl('div');
    const paperBox = mkEl('div');
    paperBox.id = 'tv-acc-sw-paper-box';
    for (let i = 0; i < 100; i++) {
        const r = mkEl('div', 'tv-paper-sw-row');
        r.textContent = `Paper Account ${i + 1} USD`;
        paperBox.appendChild(r);
    }
    const mt5Wrap = mkEl('div');
    for (let i = 0; i < 100; i++) {
        const r = mkEl('div', 'tv-acc-sw-row');
        r.setAttribute('data-acc-id', `m_${i}`);
        r.textContent = `MT5 #${1000 + i} Deriv-Demo ${i === 42 ? 'ACTIVE' : ''}`;
        mt5Wrap.appendChild(r);
    }
    const ftr = mkEl('div');
    pop.appendChild(hdr);
    pop.appendChild(paperBox);
    pop.appendChild(mt5Wrap);
    pop.appendChild(ftr);

    assert.equal(ctx.TVAccountSwitcherUI.enhance(pop), true);

    // 1. Default view opens on Live tab (no Paper clutter!), collapses 100 MT5 -> 8 + 1 pinned ACTIVE = 9 visible
    const shownDefault = pop.querySelectorAll('.tv-paper-sw-row, .tv-acc-sw-row').filter((r) => !r.classList.contains('tv-asw-hidden') && r.style.display !== 'none');
    assert.equal(shownDefault.length, 9);
    assert.ok(pop.querySelector('.tv-paper-sw-row').classList.contains('tv-asw-hidden'), 'Hidden Paper row must carry .tv-asw-hidden so CSS display:flex !important cannot override it');
    assert.ok(src.includes('.tv-asw-pop .tv-asw-hidden { display: none !important; }'), 'Stylesheet must force .tv-asw-hidden to display:none !important');
    const activeRow = pop.querySelector('.tv-acc-sw-row.is-current');
    assert.ok(activeRow && activeRow.textContent.includes('1042') && !activeRow.classList.contains('tv-asw-hidden'));

    // 2. Search (> 8 rows) instantly filters across all 200 accounts (Live + Paper, even collapsed ones!)
    const inp = pop.querySelector('.tv-asw-search');
    inp.value = '1099';
    inp.oninput();
    const afterSearch = pop.querySelectorAll('.tv-paper-sw-row, .tv-acc-sw-row').filter((r) => !r.classList.contains('tv-asw-hidden') && r.style.display !== 'none');
    assert.equal(afterSearch.length, 1);
    assert.ok(afterSearch[0].textContent.includes('#1099'));

    // 3. Clearing search + clicking Paper tab shows 8 collapsed Paper rows; clicking Show More reveals all 100 (0 MT5)
    inp.value = '';
    inp.oninput();
    const paperTab = pop.querySelector('.tv-asw-tab[data-filter="paper"]');
    paperTab.onclick({ stopPropagation() {} });
    const paperVis = pop.querySelectorAll('.tv-paper-sw-row').filter((r) => !r.classList.contains('tv-asw-hidden') && r.style.display !== 'none');
    const mt5Vis = pop.querySelectorAll('.tv-acc-sw-row').filter((r) => !r.classList.contains('tv-asw-hidden') && r.style.display !== 'none');
    assert.equal(paperVis.length, 8);
    assert.equal(mt5Vis.length, 0);
    const moreBtn = pop.querySelector('.tv-asw-more[data-kind="paper"]');
    assert.ok(moreBtn, 'Paper > 8 must show expandable Show More button');
    moreBtn.onclick({ stopPropagation() {} });
    assert.equal(pop.querySelectorAll('.tv-paper-sw-row').filter((r) => !r.classList.contains('tv-asw-hidden') && r.style.display !== 'none').length, 100);
    assert.equal(moreBtn.textContent, 'Show less');
});
