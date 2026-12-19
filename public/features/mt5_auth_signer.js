/**
 * Synchronous Pure-JS HMAC-SHA256 Short-Lived Session Token Signer (`bvs1.*`)
 * Matches `mt5-bridge-server/session_auth.py` byte-for-byte.
 *
 * Security properties:
 * - Zero master API key in routine DevTools HTTP headers or WebSocket frames.
 * - Derived locally in < 0.2ms (no extra boot round-trip, zero chart latency).
 * - Rotates automatically every 5 minutes (15-minute server-side TTL).
 * - Rotating the master API key immediately invalidates all issued `bvs1.*` tokens.
 */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.TVMt5AuthSigner = api;
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
    'use strict';

    const TOKEN_PREFIX = 'bvs1';
    const DEFAULT_TTL_SEC = 900;     // 15 minutes
    const ROTATE_AFTER_SEC = 300;    // refresh token every 5 minutes
    const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

    // FIPS 180-4 SHA-256 initial hash values & round constants
    const K = new Uint32Array([
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ]);

    function utf8Bytes(str) {
        const s = String(str || '');
        if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s);
        const out = [];
        for (let i = 0; i < s.length; i++) {
            let c = s.charCodeAt(i);
            if (c < 0x80) out.push(c);
            else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
            else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
                const c2 = s.charCodeAt(++i);
                c = 0x10000 + (((c & 0x3ff) << 10) | (c2 & 0x3ff));
                out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
            } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
        }
        return new Uint8Array(out);
    }

    function sha256(msgBytes) {
        const len = msgBytes.length;
        const bitLen = len * 8;
        const padLen = ((len + 9 + 63) & ~63);
        const buf = new Uint8Array(padLen);
        buf.set(msgBytes);
        buf[len] = 0x80;
        const dv = new DataView(buf.buffer);
        const hi = Math.floor(bitLen / 0x100000000);
        const lo = bitLen >>> 0;
        dv.setUint32(padLen - 8, hi, false);
        dv.setUint32(padLen - 4, lo, false);

        let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
        let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
        const w = new Uint32Array(64);

        for (let off = 0; off < padLen; off += 64) {
            for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
            for (let i = 16; i < 64; i++) {
                const x = w[i - 15], y = w[i - 2];
                const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
                const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
                w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
            }
            let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
            for (let i = 0; i < 64; i++) {
                const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
                const ch = (e & f) ^ ((~e) & g);
                const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
                const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
                const maj = (a & b) ^ (a & c) ^ (b & c);
                const t2 = (S0 + maj) >>> 0;
                h = g; g = f; f = e; e = (d + t1) >>> 0;
                d = c; c = b; b = a; a = (t1 + t2) >>> 0;
            }
            h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
            h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
        }
        const out = new Uint8Array(32);
        const odv = new DataView(out.buffer);
        odv.setUint32(0, h0, false); odv.setUint32(4, h1, false); odv.setUint32(8, h2, false); odv.setUint32(12, h3, false);
        odv.setUint32(16, h4, false); odv.setUint32(20, h5, false); odv.setUint32(24, h6, false); odv.setUint32(28, h7, false);
        return out;
    }

    function hmacSha256(keyBytes, msgBytes) {
        const block = 64;
        let k = keyBytes.length > block ? sha256(keyBytes) : keyBytes;
        const ipad = new Uint8Array(block + msgBytes.length);
        const opad = new Uint8Array(block + 32);
        for (let i = 0; i < block; i++) {
            const kb = i < k.length ? k[i] : 0;
            ipad[i] = kb ^ 0x36;
            opad[i] = kb ^ 0x5c;
        }
        ipad.set(msgBytes, block);
        opad.set(sha256(ipad), block);
        return sha256(opad);
    }

    function b64urlNoPad(bytes) {
        let out = '';
        for (let i = 0; i < bytes.length; i += 3) {
            const b0 = bytes[i];
            const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
            const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
            const n = (b0 << 16) | (b1 << 8) | b2;
            out += B64URL[(n >>> 18) & 63] + B64URL[(n >>> 12) & 63];
            if (i + 1 < bytes.length) out += B64URL[(n >>> 6) & 63];
            if (i + 2 < bytes.length) out += B64URL[n & 63];
        }
        return out;
    }

    function randomNonce(numBytes = 12) {
        const raw = new Uint8Array(numBytes);
        const g = typeof globalThis !== 'undefined' ? globalThis : null;
        if (g && g.crypto && typeof g.crypto.getRandomValues === 'function') {
            g.crypto.getRandomValues(raw);
        } else {
            for (let i = 0; i < numBytes; i++) raw[i] = Math.floor(Math.random() * 256);
        }
        return b64urlNoPad(raw);
    }

    function keyTag(str) {
        // Fast non-reversible cache fingerprint (never stores master key plaintext in cache keys)
        const d = sha256(utf8Bytes('tv_auth_fp:' + str));
        return b64urlNoPad(d.subarray(0, 8));
    }

    const _tokenCache = new Map();

    function isSessionToken(tok) {
        return typeof tok === 'string' && tok.startsWith(`${TOKEN_PREFIX}.`);
    }

    function mintSessionToken(masterKey, ttlSec = DEFAULT_TTL_SEC, nowSec = null, nonce = null) {
        const key = String(masterKey || '').trim();
        if (!key || key.toLowerCase() === 'none') return '';
        const effTtl = Math.max(60, Math.min(3600, Math.floor(Number(ttlSec || DEFAULT_TTL_SEC))));
        const now = Math.floor(nowSec != null ? Number(nowSec) : (Date.now() / 1000));
        const exp = now + effTtl;
        const tokNonce = String(nonce || randomNonce(12)).trim();
        const sig = b64urlNoPad(hmacSha256(utf8Bytes(key), utf8Bytes(`${TOKEN_PREFIX}:${exp}:${tokNonce}`)));
        return `${TOKEN_PREFIX}.${exp}.${tokNonce}.${sig}`;
    }

    function getAuthToken(masterKey, epId = 'default', opts = {}) {
        const key = String(masterKey || '').trim();
        if (!key || key.toLowerCase() === 'none') return '';
        if (isSessionToken(key)) return key;
        const nowSec = Math.floor((opts.nowMs != null ? Number(opts.nowMs) : Date.now()) / 1000);
        const cacheKey = `${epId || 'default'}:${keyTag(key)}`;
        const cached = _tokenCache.get(cacheKey);
        if (cached && cached.rotateAt > nowSec && cached.exp > nowSec + 60) {
            return cached.token;
        }
        const ttlSec = Math.max(60, Math.min(3600, Math.floor(Number(opts.ttlSec || DEFAULT_TTL_SEC))));
        const token = mintSessionToken(key, ttlSec, nowSec);
        _tokenCache.set(cacheKey, {
            token,
            exp: nowSec + ttlSec,
            rotateAt: nowSec + Math.min(ROTATE_AFTER_SEC, Math.floor(ttlSec * 0.5))
        });
        while (_tokenCache.size > 32) {
            const first = _tokenCache.keys().next().value;
            if (first === undefined) break;
            _tokenCache.delete(first);
        }
        return token;
    }

    function clearCache(epId = null) {
        if (!epId) { _tokenCache.clear(); return; }
        const pfx = `${epId}:`;
        for (const k of Array.from(_tokenCache.keys())) {
            if (k.startsWith(pfx)) _tokenCache.delete(k);
        }
    }

    function signRequestHeaders(masterKey, method = 'GET', path = '/', bodyStr = '', nowSec = null, nonce = null) {
        const key = String(masterKey || '').trim();
        if (!key || key.toLowerCase() === 'none') return {};
        const ts = String(Math.floor(nowSec != null ? Number(nowSec) : (Date.now() / 1000)));
        const tokNonce = String(nonce || randomNonce(12)).trim();
        const bodyBytes = utf8Bytes(typeof bodyStr === 'string' ? bodyStr : (bodyStr ? JSON.stringify(bodyStr) : ''));
        let hex = '';
        const bHash = sha256(bodyBytes);
        for (let i = 0; i < bHash.length; i++) hex += bHash[i].toString(16).padStart(2, '0');
        const canonical = `req1\n${String(method || 'GET').toUpperCase()}\n${path || '/'}\n${hex}\n${ts}\n${tokNonce}`;
        const sig = b64urlNoPad(hmacSha256(utf8Bytes(key), utf8Bytes(canonical)));
        return { 'X-Bridge-Ts': ts, 'X-Bridge-Nonce': tokNonce, 'X-Bridge-Sig': sig };
    }

    return {
        TOKEN_PREFIX,
        DEFAULT_TTL_SEC,
        sha256,
        hmacSha256,
        b64urlNoPad,
        isSessionToken,
        mintSessionToken,
        getAuthToken,
        signRequestHeaders,
        clearCache
    };
});
