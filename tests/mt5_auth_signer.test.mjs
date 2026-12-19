import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadSigner() {
    const sb = { window: {}, Map, Uint8Array, Uint32Array, DataView, Math, Date, Number, String, TextEncoder, crypto: crypto.webcrypto };
    sb.globalThis = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/mt5_auth_signer.js'), 'utf8'), sb);
    return sb.TVMt5AuthSigner;
}

test('mt5_auth_signer HMAC-SHA256 matches Node crypto (RFC 4231 vectors & Python bvs1 format)', () => {
    const signer = loadSigner();
    // Test vector 1: short key
    const k1 = Buffer.from('key', 'utf8');
    const m1 = Buffer.from('The quick brown fox jumps over the lazy dog', 'utf8');
    const got1 = Buffer.from(signer.hmacSha256(k1, m1)).toString('hex');
    const exp1 = crypto.createHmac('sha256', k1).update(m1).digest('hex');
    assert.equal(got1, exp1);

    // Test vector 2: key longer than SHA-256 block size (64 bytes)
    const k2 = Buffer.alloc(131, 0xaa);
    const m2 = Buffer.from('Test Using Larger Than Block-Size Key - Hash Key First', 'utf8');
    const got2 = Buffer.from(signer.hmacSha256(k2, m2)).toString('hex');
    const exp2 = crypto.createHmac('sha256', k2).update(m2).digest('hex');
    assert.equal(got2, exp2);

    // Exact bvs1 token parity with mt5-bridge-server/session_auth.py
    const master = 'test_master_secret_key_for_hmac_999';
    const nowSec = 1797647000;
    const nonce = 'AbCdEfGh12345678';
    const tok = signer.mintSessionToken(master, 900, nowSec, nonce);
    const expSig = crypto.createHmac('sha256', master)
        .update(`bvs1:${nowSec + 900}:${nonce}`)
        .digest('base64url');
    assert.equal(tok, `bvs1.${nowSec + 900}.${nonce}.${expSig}`);
    assert.ok(!tok.includes(master));
});

test('getAuthToken caches for 5m, rotates automatically, and invalidates on key change', () => {
    const signer = loadSigner();
    const masterA = 'master_key_alpha_12345';
    const masterB = 'master_key_beta_67890';
    const t0 = 1797647000 * 1000;

    const tok1 = signer.getAuthToken(masterA, 'ep1', { nowMs: t0 });
    const tok2 = signer.getAuthToken(masterA, 'ep1', { nowMs: t0 + 120_000 }); // +2m cached
    const tok3 = signer.getAuthToken(masterA, 'ep1', { nowMs: t0 + 305_000 }); // +5m5s rotated
    const tok4 = signer.getAuthToken(masterB, 'ep1', { nowMs: t0 + 120_000 }); // new key

    assert.ok(signer.isSessionToken(tok1));
    assert.equal(tok1, tok2);
    assert.notEqual(tok1, tok3);
    assert.notEqual(tok1, tok4);
    assert.equal(signer.getAuthToken('none', 'ep1'), '');
});

test('mt5_api.js removes duplicate X-Bridge-Key header and signs HTTP + WS auth frames', () => {
    const src = fs.readFileSync(path.join(ROOT, 'public/mt5_api.js'), 'utf8');
    assert.ok(!src.includes("h['X-Bridge-Key'] = key;"), 'duplicate X-Bridge-Key header must be removed');
    assert.ok(src.includes('const tok = this._authTok(ep);'));
    assert.ok(src.includes('token: this._authTok(targetEp),'));
    assert.ok(src.includes('token: this._authTok(ep),'));
    assert.ok(src.includes('const rawKey = this._authTok(ep);'));
    assert.ok(src.includes('token: this._authTok(ep) || undefined'));

    const mainSrc = fs.readFileSync(path.join(ROOT, 'public/main.js'), 'utf8');
    assert.ok(mainSrc.includes("features/mt5_auth_signer.js?v=20261219as2"));

    const uiSrc = fs.readFileSync(path.join(ROOT, 'public/mt5_ui.js'), 'utf8');
    assert.ok(uiSrc.includes("sha384-hStSInNIZ8ljtOVrmrgf7zdHMapaLBWoSnPTtF0nzsybp4+LuhDz6sHuEVpWIX8o"));
    assert.ok(!uiSrc.includes("'X-API-Key': ep.apiKey"));

    const bvSrc = fs.readFileSync(path.join(ROOT, 'public/features/mt5_fleet/bridges_view.js'), 'utf8');
    assert.ok(bvSrc.includes('mt5-btn-toggle-url-mask'));
    assert.ok(bvSrc.includes('Gists: Read'));

    const signer = loadSigner();
    const body = '{"symbol":"XAUUSD","volume":0.01}';
    const hdrs = signer.signRequestHeaders('test_master_secret_key_for_hmac_999', 'POST', '/api/orders', body, 1797647000, 'ReqNonce_12345678');
    const expHash = crypto.createHash('sha256').update(body).digest('hex');
    const expSig = crypto.createHmac('sha256', 'test_master_secret_key_for_hmac_999')
        .update(`req1\nPOST\n/api/orders\n${expHash}\n1797647000\nReqNonce_12345678`)
        .digest('base64url');
    assert.equal(hdrs['X-Bridge-Ts'], '1797647000');
    assert.equal(hdrs['X-Bridge-Nonce'], 'ReqNonce_12345678');
    assert.equal(hdrs['X-Bridge-Sig'], expSig);

    // fyers-relay must promote Authorization Bearer (bvs1.*) into X-Bridge-Key before stripping Authorization
    for (const rel of ['public/features/fyers_indus_history.js', 'public/features/fyers_symbol_spec.js']) {
        const s = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        assert.ok(s.includes("hdrs['X-Bridge-Key'] = hdrs.Authorization.replace(/^Bearer\\s+/i, '').trim()"), `${rel} must promote Bearer token to X-Bridge-Key`);
    }
});
