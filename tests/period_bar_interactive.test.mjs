import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function loadWidget() {
    const src = fs.readFileSync(path.resolve('public/features/equity_curve_interactive.js'), 'utf8');
    const sb = { window: null, console, Math, Date, Number, String, Array, Set, Map, Int32Array, Float64Array };
    sb.window = sb;
    sb.globalThis = sb;
    vm.runInNewContext(src, sb, { filename: 'equity_curve_interactive.js' });
    return sb.TVEquityCurveInteractive;
}

test('renderBarHtml outputs Best/Worst badges, crosshair, hover band, dot, tooltip, and preserves click-to-filter keys', () => {
    const W = loadWidget();
    const theme = { isDark: false, bg: '#fff', subBg: '#f8fafc', border: '#e2e8f0', text: '#0f172a', muted: '#64748b', accent: '#2962ff' };
    const periods = [
        { key: '2025-11', label: 'Nov 2025', shortLabel: 'Nov 25', net: 53000, gross: 54000, charges: 1000, wins: 8, trades: new Array(10) },
        { key: '2026-01', label: 'Jan 2026', shortLabel: 'Jan 26', net: -42000, gross: -40000, charges: 2000, wins: 2, trades: new Array(9) },
        { key: '2026-02', label: 'Feb 2026', shortLabel: 'Feb 26', net: 21000, gross: 22000, charges: 1000, wins: 5, trades: new Array(7) },
    ];
    const html = W.renderBarHtml({ periodsAsc: periods, selectedKey: '2026-01', sym: '₹', theme, chartH: 180, instanceKey: 'fyers' });
    assert.ok(html.includes('tv-pnl-bar-wrap'), 'wrap hook required');
    assert.ok(html.includes('Best <strong style="color:#089981;">+₹53,000</strong> (Nov 25)'), 'Best badge required');
    assert.ok(html.includes('Worst <strong style="color:#f23645;">-₹42,000</strong> (Jan 26)'), 'Worst badge required');
    assert.ok(html.includes('data-period-key="2026-01"'), 'click-to-filter data-period-key preserved');
    assert.ok(html.includes('tv-pnl-bar-band') && html.includes('tv-pnl-bar-xhair') && html.includes('tv-pnl-bar-dot') && html.includes('tv-pnl-bar-tip'), 'interactive SVG & tooltip layers required');
});

test('bindBars drives hover crosshair, tooltip flip/content, and hide on mouseleave', () => {
    const W = loadWidget();
    const theme = { isDark: false, bg: '#fff', subBg: '#f8fafc', border: '#e2e8f0', text: '#0f172a', muted: '#64748b', accent: '#2962ff' };
    W.renderBarHtml({
        periodsAsc: [
            { key: '2025-12', label: 'Dec 2025', shortLabel: 'Dec 25', net: 15000, gross: 16000, charges: 1000, wins: 6, trades: new Array(10) },
            { key: '2026-01', label: 'Jan 2026', shortLabel: 'Jan 26', net: -9500, gross: -9000, charges: 500, wins: 1, trades: new Array(4) },
        ],
        selectedKey: '2026-01', sym: '₹', theme, chartH: 180, instanceKey: 'test_bind'
    });
    const mkEl = () => ({ attrs: {}, style: {}, innerHTML: '', setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; } });
    const band = mkEl(); const xhair = mkEl(); const dot = mkEl(); const tip = mkEl();
    const svg = {
        getBoundingClientRect: () => ({ left: 0, width: 400 }),
        onmousemove: null, onmouseleave: null, ontouchstart: null, ontouchmove: null, ontouchend: null,
    };
    const plot = {
        querySelector: (s) => ({ svg, '.tv-pnl-bar-band': band, '.tv-pnl-bar-xhair': xhair, '.tv-pnl-bar-dot': dot, '.tv-pnl-bar-tip': tip }[s] || null),
    };
    const wrap = {
        getAttribute: (k) => (k === 'data-bar-id' ? 'bar_test_bind' : null),
        querySelector: (s) => (s === '.tv-pnl-bar-plot' ? plot : null),
    };
    const slot = { querySelectorAll: (s) => (s === '.tv-pnl-bar-wrap' ? [wrap] : []) };
    W.bind(slot);

    // Hover right half (Jan 2026 selected negative bar)
    svg.onmousemove({ clientX: 300 });
    assert.equal(tip.style.display, 'block');
    assert.equal(tip.style.left, '8px', 'tooltip flips left on right half');
    assert.ok(tip.innerHTML.includes('Jan 2026') && tip.innerHTML.includes('-₹9,500.00') && tip.innerHTML.includes('Win 25%') && tip.innerHTML.includes('click to clear'));
    assert.equal(dot.attrs.fill, '#f23645');
    assert.equal(xhair.style.display, '');

    // Hover left half (Dec 2025 unselected positive bar)
    svg.onmousemove({ clientX: 50 });
    assert.equal(tip.style.right, '8px', 'tooltip flips right on left half');
    assert.ok(tip.innerHTML.includes('Dec 2025') && tip.innerHTML.includes('+₹15,000.00') && tip.innerHTML.includes('Win 60%') && tip.innerHTML.includes('Click bar to filter'));
    assert.equal(dot.attrs.fill, '#089981');

    svg.onmouseleave();
    assert.equal(tip.style.display, 'none');
    assert.equal(xhair.style.display, 'none');
    assert.equal(dot.style.display, 'none');
    assert.equal(band.style.display, 'none');
});
