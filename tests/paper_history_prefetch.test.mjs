import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const php = require('../public/features/paper_history_prefetch.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('buildChunks splits ranges newest-to-oldest within window cap', () => {
    const day = 86400;
    const chunks = php.buildChunks(0, 200 * day, 90 * day);
    assert.equal(chunks.length, 3);
    assert.deepEqual(chunks[0], { from: 110 * day, to: 200 * day });
    assert.deepEqual(chunks[1], { from: 20 * day, to: 110 * day });
    assert.deepEqual(chunks[2], { from: 0, to: 20 * day });
});

test('getChunkWindowSec and getEffectiveDays respect FYERS/MT5 API limits', () => {
    assert.equal(php.getChunkWindowSec('FYERS', '5S'), 25 * 86400);
    assert.equal(php.getChunkWindowSec('FYERS', '5'), 90 * 86400);
    assert.equal(php.getChunkWindowSec('MT5', '5'), 60 * 86400);
    assert.equal(php.getChunkWindowSec('FYERS', '1D'), 365 * 86400);
    assert.equal(php.getEffectiveDays('5S', 3650), 30);
    assert.equal(php.getEffectiveDays('5', 3650), 1825);
    assert.equal(php.getEffectiveDays('1D', 3650), 3650);
});

test('inferBrokerForTicker and resolveSymbolForFetch detect FYERS vs MT5 accurately', () => {
    assert.equal(php.inferBrokerForTicker('NIFTY50-INDEX', null, []), 'FYERS');
    assert.equal(php.resolveSymbolForFetch('NIFTY50-INDEX', 'FYERS', []), 'NSE:NIFTY50-INDEX');
    assert.equal(php.inferBrokerForTicker('XAUUSD', null, []), 'MT5');
    assert.equal(php.inferBrokerForTicker('BTCUSD', { brokerBindMode: 'strict_broker_server', boundBrokerKey: 'fyers' }, []), 'FYERS');
    assert.equal(php.inferBrokerForTicker('RELIANCE-EQ', null, [{ symbol: 'NSE:RELIANCE-EQ', broker: 'FYERS' }]), 'FYERS');
});

test('isHardStopError stops spamming on plan/auth/invalid symbol limits', () => {
    assert.equal(php.isHardStopError('Standard plan limit of 10 requests/day'), true);
    assert.equal(php.isHardStopError('401 Unauthorized token'), true);
    assert.equal(php.isHardStopError('Please provide a valid symbol'), true);
    assert.equal(php.isHardStopError('Temporary network blip'), false);
});

test('broker_panel keeps Paper tab visible even with 1 empty active account or archived accounts', () => {
    const bp = fs.readFileSync(path.join(ROOT, 'public/features/broker_panel.js'), 'utf8');
    assert.ok(bp.includes('paperSnap.accounts.length > 0'), 'paperVisible must allow 1 active account');
    assert.ok(bp.includes('getArchivedAccounts'), 'paperVisible must consider archived accounts');
});
