import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('StrategyTesterUI.updateData never calls show() under unified bottom dock', () => {
    const src = read('public/strategy_tester_ui.js');
    const idx = src.indexOf('background recalculations (scroll/bars/ticks) must NEVER reopen a closed dock!');
    assert.ok(idx > -1, 'updateData must short-circuit under unified bottom dock');
    const block = src.slice(idx, idx + 420);
    assert.match(block, /activate:\s*false/);
    assert.doesNotMatch(block.split('} else if')[0], /this\.show\(/);
});

test('bottom_dock.js never reopens a closed dock during strategy sync, detach, or boot restore', () => {
    const src = read('public/features/bottom_dock.js');
    assert.match(src, /if \(opts\?\.ifOpen && !this\.isOpen\)/);
    assert.match(src, /openSubTab\?\.\('chains', \{ silent: !this\.isOpen \}\)/);
    assert.match(src, /if \(this\.activeTabId === 'strategy'\) this\.openTab\('paper', \{ ifOpen: true \}\);/);
    assert.match(src, /if \(\(forcedOpenStrategy && this\._savedWasOpen !== false\) \|\| this\._savedWasOpen\)/);
    assert.match(src, /if \(this\.activeTabId === 'strategy'\) this\.openTab\(this\.resolvePreferredTabId\(\), \{ ifOpen: true \}\);/);
    assert.match(src, /this\.openTab\(this\.getPreferredBrokerTabId\(\), \{ ifOpen: true \}\);/);
});

test('dock_popout and paper_strategy_tabs respect closed bottom dock state', () => {
    const pop = read('public/features/indicator_strategy/dock_popout.js');
    assert.match(pop, /if \(dock\.isOpen && fallback\) dock\.openTab\?\.\(fallback\);/);

    const pst = read('public/features/indicator_strategy/paper_strategy_tabs.js');
    assert.match(pst, /const allowOpen = !opts \|\| !opts\.silent \|\| Boolean\(root\.TVBottomDock\?\.isOpen\);/);
    assert.match(pst, /if \(allowOpen\) root\.TVBottomDock\?\.openTab\?\.\('paper'\);/);
});
