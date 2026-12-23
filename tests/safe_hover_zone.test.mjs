import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('hover_price_scale clears stale _tvLastCss on rail hide, resets restoring on user override, and repositions safe-zone label', () => {
    const src = fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale.js'), 'utf8');

    // 1. Every bracket rail.style.display = 'none' inside renderOrderGroupBrackets must invalidate rail._tvLastCss so identical next hover restores display:block
    const rStart = src.indexOf('function renderOrderGroupBrackets(');
    const rEnd = src.indexOf('function isCardHoveredForClose(');
    assert.ok(rStart > 0 && rEnd > rStart, 'renderOrderGroupBrackets body found');
    const rBody = src.slice(rStart, rEnd);
    const hideLines = rBody.match(/rail\.style\.display = 'none';[^\n]*/g) || [];
    assert.ok(hideLines.length >= 3, `expected >= 3 bracket rail hide sites, got ${hideLines.length}`);
    for (const ln of hideLines) {
        assert.ok(ln.includes("rail._tvLastCss = ''"), `missing _tvLastCss reset on: ${ln}`);
    }
    assert.match(rBody, /else if \(rail\.style\.display !== 'block'\) \{\s*rail\.style\.display = 'block';/);

    // 2. markUserOverride must clear restoring so user scroll/click during 220ms restore never permanently hides safe zone
    const muBlock = src.match(/function markUserOverride\(ui\) \{[\s\S]*?\n    \}/);
    assert.ok(muBlock, 'markUserOverride found');
    assert.match(muBlock[0], /ui\._hoverScaleState\.restoring = false;/);

    // 3. zoneEl update branch must include chipPos in nextZoneKey and reposition/create/remove [data-c="lbl"]
    assert.match(src, /const nextZoneKey = `\$\{zoneCfg\.ticket\}:[^`]*\$\{zoneCfg\.chipPos\}`;/);
    assert.match(src, /const lblEl = zoneEl\.querySelector\('\[data-c="lbl"\]'\);/);
});
