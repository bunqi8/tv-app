import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadMod() {
    const ctx = { console, Date, Math, Map, Set, Array, Object, Number, String, Boolean, RegExp, setTimeout, clearTimeout };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(new URL('../public/features/indicator_strategy/chains_csv_compare.js', import.meta.url), 'utf8'), ctx);
    return ctx.TVChainsCsvCompare;
}

test('TVChainsCsvCompare parses RFC-4180 CSVs, flags exact/drift/only/structural diffs, and honors tolerance', () => {
    const mod = loadMod();
    const csvA = [
        'Chain #,Chain ID,Side,Status,Outcome,Start,End,Legs In,Legs Out,SL,TP,Net PnL',
        '3,C_EXACT,LONG,CLOSED,TP,"Dec 23, 01:00 PM","Dec 23, 02:00 PM",1,1,3600.00,3620.00,10.00',
        '2,C_DRIFT,SHORT,CLOSED,SL,"Dec 22, 10:00 AM","Dec 22, 11:00 AM",1,1,3650.00,3610.00,-20.00',
        '1,C_STRUCT,SHORT,CLOSED,TP,"Dec 18, 01:00 PM","Dec 18, 02:30 PM",2,1,3693.88,3658.62,28.66',
        '4,C_ONLYA,LONG,CLOSED,BE,"Dec 17, 01:00 PM","Dec 17, 02:00 PM",1,1,3590.00,3610.00,0.00',
    ].join('\r\n');
    const csvB = [
        'Chain #,Chain ID,Side,Status,Outcome,Start,End,Legs In,Legs Out,SL,TP,Net PnL',
        '99,C_EXACT,LONG,CLOSED,TP,"Dec 23, 01:00 PM","Dec 23, 02:00 PM",1,1,3600.00,3620.00,10.00',
        '98,C_DRIFT,SHORT,CLOSED,SL,"Dec 22, 10:00 AM","Dec 22, 11:00 AM",1,1,3650.00,3610.04,-20.04',
        '97,C_STRUCT,SHORT,CLOSED,TP,"Dec 18, 01:00 PM","Dec 18, 02:30 PM",1,1,3692.63,3661.11,12.46',
        '96,C_ONLYB,SHORT,OPEN,OPEN,"Dec 23, 03:00 PM",OPEN,1,0,3660.00,3590.00,5.00',
    ].join('\n');

    const a = mod.parseChainsCsv(csvA);
    const b = mod.parseChainsCsv(csvB);
    assert.equal(a.rows.length, 4);
    assert.equal(b.rows.length, 4);

    // Strict tolerance 0.00
    const strict = mod.compareChainCsvs(a.rows, b.rows, { tolerance: 0 });
    assert.equal(strict.summary.exact, 1); // ignores Chain # shift (3 vs 99)
    assert.equal(strict.summary.drift, 2);
    assert.equal(strict.summary.onlyA, 1);
    assert.equal(strict.summary.onlyB, 1);
    assert.equal(strict.summary.legsMismatch, 1);
    assert.equal(strict.summary.pnlDelta, 11.24); // 18.66 - 7.42

    // Tolerance 0.05 turns C_DRIFT (-0.04) into exact
    const loose = mod.compareChainCsvs(a.rows, b.rows, { tolerance: 0.05 });
    assert.equal(loose.summary.exact, 2);
    assert.equal(loose.summary.drift, 1);

    const diffRows = mod.buildDiffCsvRows(strict.rows.filter((r) => r.key === 'C_STRUCT'));
    assert.equal(diffRows[0][0], 'DRIFT');
    assert.equal(diffRows[0][11], '16.20');
    assert.ok(diffRows[0][12].includes('Legs In: 2 vs 1'));
});

test('TVChainsCsvCompare handles fallback Start|Side matching when Chain ID is absent', () => {
    const mod = loadMod();
    const a = mod.parseChainsCsv('Side,Outcome,Start,Net PnL\nLONG,TP,"Dec 20, 01:00 PM",12.50\nSHORT,SL,"Dec 21, 02:00 PM",-5.00');
    const b = mod.parseChainsCsv('Side,Outcome,Start,Net PnL\nLONG,TP,"Dec 20, 01:00 PM",12.50\nSHORT,TP,"Dec 21, 02:00 PM",8.00');
    const res = mod.compareChainCsvs(a.rows, b.rows, { tolerance: 0 });
    assert.equal(res.summary.exact, 1);
    assert.equal(res.summary.drift, 1);
    assert.equal(res.summary.outcomeMismatch, 1);
    assert.equal(res.summary.pnlDelta, -13);
});
