import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function loadStack(initialPositions = []) {
    const mathPath = require.resolve('../public/features/indicator_strategy/tester_math.js');
    const runnerPath = require.resolve('../public/features/indicator_strategy/runner.js');
    const bridgePath = require.resolve('../public/features/indicator_strategy/tester_bridge.js');
    const chainMathPath = require.resolve('../public/features/indicator_strategy/chain_math.js');
    for (const p of [mathPath, runnerPath, bridgePath, chainMathPath]) delete require.cache[p];

    const placedOrders = [];
    const modifiedPositions = [];
    const configs = [];
    const recordedToBridge = [];
    const positions = initialPositions.slice();

    const win = {
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        tvWidget: { activeChart: () => ({ symbol: () => 'DERIV:BTCUSD', resolution: () => '1' }) },
        TradeUIInstance: { currentSymbol: 'DERIV:BTCUSD' },
        PaperTrading: {
            getAccountById: (id) => ({ id, balance: 100000, initialBalance: 100000 }),
            getPositions: () => positions,
            placeOrder: (o) => { placedOrders.push(o); return { ok: true }; },
            closePosition: () => ({ ok: true }),
            modifyPosition: (patch) => {
                modifiedPositions.push(patch);
                const p = positions.find((x) => x.ticket === patch.ticket);
                if (p && patch.sl !== undefined) p.sl = patch.sl;
                if (p && patch.tp !== undefined) p.tp = patch.tp;
                return { ok: true };
            },
        },
        TVIndicatorStrategyStore: {
            listAllConfigsSync: () => configs,
        },
        TVStrategyTesterBridge: {
            recordStudySignal: (name, bar, intent, meta) => {
                const M = win.TVStrategyTesterMath;
                const ok = M.shouldAcceptSignal(intent, meta.closed, meta.accountTiming || win.TVIndicatorStrategyRunner.getExecTiming(name));
                if (ok) recordedToBridge.push({ name, time: bar.time, action: intent.action, closed: meta.closed, trigger: M.resolveSignalTrigger(intent) });
                return ok;
            },
        },
    };
    const origWin = globalThis.window;
    globalThis.window = win;

    const ChainMath = require(chainMathPath);
    const TesterMath = require(mathPath);
    const Runner = require(runnerPath);
    return {
        ChainMath, TesterMath, Runner, win, configs, placedOrders, modifiedPositions, recordedToBridge, positions,
        restore: () => {
            if (origWin === undefined) delete globalThis.window;
            else globalThis.window = origWin;
        },
    };
}

function makePine(barRef) {
    return {
        Std: {
            time: () => barRef.time,
            open: () => barRef.open,
            high: () => barRef.high,
            low: () => barRef.low,
            close: () => barRef.close,
            volume: () => barRef.volume || 1,
        },
    };
}

test('default bar_close drops vanished intrabar repaint and executes only confirmed bar close', () => {
    const env = loadStack();
    try {
        env.configs.push({
            accountId: 'paper_1', enabled: true, ruleMode: 'hook', runMode: 'live',
            execTiming: 'bar_close', indicatorName: 'EMA Test', chainMode: 'sequential',
            sizingMode: 'fixed_lots', fixedLots: 0.01,
        });
        const barStates = [];
        let tickSignals = [];
        const instance = {
            signals: (bar, ctx, gi, out, barState) => {
                barStates.push(barState);
                return tickSignals;
            },
        };
        const t0 = Date.now() - 10_000;
        const t1 = t0 + 60_000;
        const t2 = t1 + 60_000;
        const formingCtx = { symbol: { isLastBar: true } };

        // Bar t0: intrabar cross appears then vanishes before bar close
        tickSignals = [{ action: 'BUY', tag: 'ema_cross', price: 47150 }];
        env.Runner.dispatchStudySignals(instance, 'EMA Test', makePine({ time: t0, open: 47100, high: 47160, low: 47095, close: 47150 }), formingCtx, () => {}, []);
        assert.equal(env.placedOrders.length, 0, 'must NOT open BUY intrabar under default bar_close');
        assert.equal(env.recordedToBridge.length, 0, 'must NOT lock unclosed intrabar BUY into bridge buffer');
        assert.equal(barStates[0].closed, false);

        tickSignals = [];
        env.Runner.dispatchStudySignals(instance, 'EMA Test', makePine({ time: t0, open: 47100, high: 47160, low: 47080, close: 47090 }), formingCtx, () => {}, []);
        // Rollover to t1 -> t0 final state was [] so zero ghost trade fires
        env.Runner.dispatchStudySignals(instance, 'EMA Test', makePine({ time: t1, open: 47090, high: 47100, low: 47085, close: 47095 }), formingCtx, () => {}, []);
        assert.equal(env.placedOrders.length, 0, 'vanished intrabar cross must fire ZERO orders on bar close');
        assert.equal(env.recordedToBridge.length, 0);

        // Bar t1: cross stays valid until bar close -> executes once when t2 opens
        tickSignals = [{ action: 'BUY', tag: 'ema_cross', price: 47140 }];
        env.Runner.dispatchStudySignals(instance, 'EMA Test', makePine({ time: t1, open: 47090, high: 47145, low: 47085, close: 47140 }), formingCtx, () => {}, []);
        assert.equal(env.placedOrders.length, 0, 'still forming on t1');

        tickSignals = [];
        env.Runner.dispatchStudySignals(instance, 'EMA Test', makePine({ time: t2, open: 47140, high: 47150, low: 47135, close: 47145 }), formingCtx, () => {}, []);
        assert.equal(env.placedOrders.length, 1, 'confirmed close on t1 must execute exactly once on rollover');
        assert.equal(env.recordedToBridge.length, 1);
        assert.equal(env.recordedToBridge[0].closed, true);
        assert.equal(env.recordedToBridge[0].time, t1);
    } finally {
        env.restore();
    }
});

test('strategy-declared trigger:touch executes immediately intrabar without duplicating on close', () => {
    const env = loadStack();
    try {
        env.configs.push({
            accountId: 'paper_1', enabled: true, ruleMode: 'hook', runMode: 'live',
            execTiming: 'bar_close', indicatorName: 'Touch Strat', chainMode: 'sequential',
            sizingMode: 'fixed_lots', fixedLots: 0.01,
        });
        const t0 = Date.now() - 5_000;
        const t1 = t0 + 60_000;
        const formingCtx = { symbol: { isLastBar: true } };
        let tickSignals = [{ action: 'BUY', trigger: 'touch', tag: 'tl_touch', price: 47200, sl: 47110 }];
        const instance = { signals: () => tickSignals };

        env.Runner.dispatchStudySignals(instance, 'Touch Strat', makePine({ time: t0, open: 47150, high: 47205, low: 47140, close: 47200 }), formingCtx, () => {}, []);
        assert.equal(env.placedOrders.length, 1, 'touch trigger must execute immediately even when account defaults to bar_close');
        assert.equal(env.placedOrders[0].sl, 47110);
        assert.equal(env.recordedToBridge.length, 1);
        assert.equal(env.recordedToBridge[0].trigger, 'touch');

        // Bar rollover must NOT place a duplicate second order
        tickSignals = [];
        env.Runner.dispatchStudySignals(instance, 'Touch Strat', makePine({ time: t1, open: 47200, high: 47210, low: 47190, close: 47205 }), formingCtx, () => {}, []);
        assert.equal(env.placedOrders.length, 1, 'rollover must not duplicate already-executed touch order');
    } finally {
        env.restore();
    }
});

test('UPDATE_SL modifies open strategy position SL dynamically (wick tracking) and honors closedOnly', () => {
    const env = loadStack([
        { ticket: 'T1', accountId: 'paper_1', symbol: 'BTCUSD', type: 'BUY', lots: 0.01, sl: 47000, tp: 0, comment: '[STRAT:EMA1] ema3_x_ema30_above_200' },
    ]);
    try {
        env.configs.push({
            accountId: 'paper_1', enabled: true, ruleMode: 'hook', runMode: 'live',
            execTiming: 'bar_close', indicatorName: 'Wick SL Strat', chainMode: 'sequential',
            sizingMode: 'fixed_lots', fixedLots: 0.01,
        });
        const t0 = Date.now() - 5_000;
        const formingCtx = { symbol: { isLastBar: true } };

        // Intrabar wick update (default for UPDATE_SL) applies immediately
        const inst1 = { signals: () => [{ action: 'UPDATE_SL', chainId: 'EMA1', sl: 47055 }] };
        env.Runner.dispatchStudySignals(inst1, 'Wick SL Strat', makePine({ time: t0, open: 47100, high: 47120, low: 47055, close: 47090 }), formingCtx, () => {}, []);
        assert.equal(env.modifiedPositions.length, 1);
        assert.equal(env.modifiedPositions[0].sl, 47055);
        assert.equal(env.positions[0].sl, 47055);

        // Explicit closedOnly:true UPDATE_SL waits for bar close
        const inst2 = { signals: () => [{ action: 'UPDATE_SL', chainId: 'EMA1', sl: 47075, closedOnly: true }] };
        env.Runner.dispatchStudySignals(inst2, 'Wick SL Strat', makePine({ time: t0, open: 47100, high: 47120, low: 47075, close: 47095 }), formingCtx, () => {}, []);
        assert.equal(env.modifiedPositions.length, 1, 'closedOnly UPDATE_SL must wait for close');

        const inst2Roll = { signals: () => [] };
        env.Runner.dispatchStudySignals(inst2, 'Wick SL Strat', makePine({ time: t0 + 60_000, open: 47095, high: 47100, low: 47090, close: 47098 }), formingCtx, () => {}, []);
        assert.equal(env.modifiedPositions.length, 2, 'closedOnly UPDATE_SL must apply on bar rollover');
        assert.equal(env.modifiedPositions[1].sl, 47075);
        void inst2Roll;
    } finally {
        env.restore();
    }
});

test('resolveSignalTrigger handles explicit overrides cleanly', () => {
    const env = loadStack();
    try {
        const M = env.TesterMath;
        assert.equal(M.resolveSignalTrigger({ action: 'BUY' }, 'bar_close'), 'bar_close');
        assert.equal(M.resolveSignalTrigger({ action: 'BUY' }, 'intrabar'), 'intrabar');
        assert.equal(M.resolveSignalTrigger({ action: 'BUY', trigger: 'touch' }, 'bar_close'), 'touch');
        assert.equal(M.resolveSignalTrigger({ action: 'BUY', onTouch: true }, 'bar_close'), 'touch');
        assert.equal(M.resolveSignalTrigger({ action: 'BUY', closedOnly: true }, 'intrabar'), 'bar_close');
        assert.equal(M.resolveSignalTrigger({ action: 'UPDATE_SL', sl: 100 }, 'bar_close'), 'intrabar');
        assert.equal(M.resolveSignalTrigger({ action: 'UPDATE_SL', sl: 100, closedOnly: true }, 'intrabar'), 'bar_close');
    } finally {
        env.restore();
    }
});
