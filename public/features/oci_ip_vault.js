/**
 * OCI IP Guard — Hybrid Public-Key Encrypted Vault (WebCrypto + Secret GitHub Gist)
 * - Open encryption (NO password needed): seals retired IPs & archived CIDRs using RSA-OAEP pubJwk + AES-256-GCM.
 * - Brute-force hardened KDF: PBKDF2-SHA512 (1,200,000 iterations) + AES-256-GCM key wrap, optional password hint.
 * - Optional trusted-browser persistence: stores ONLY an unexportable (`extractable: false`) CryptoKey handle in IndexedDB.
 * - Lag-by-1 invariant: NEVER encrypts or uploads the active live IP (`liveIp`) until it rotates out.
 */
(function (root) {
    'use strict';

    if (root.TVOciIpVault) return;

    const VAULT_FILENAME = 'tv_oci_vault_v1.json';
    const PBKDF2_ITERATIONS = 1200000;
    const PBKDF2_HASH = 'SHA-512';
    const MIN_PASSWORD_LEN = 10;
    const MAX_SEALED_CHUNKS = 50;
    const IDB_NAME = 'tv_oci_vault_keys_v1';
    const IDB_STORE = 'keys';

    function getCrypto() {
        const c = (typeof crypto !== 'undefined' && crypto) || (root && root.crypto);
        if (!c || !c.subtle) {
            throw new Error('WebCrypto subtle API unavailable in this context (requires HTTPS or localhost).');
        }
        return c;
    }

    function bytesToB64(buf) {
        const arr = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
        let bin = '';
        const chunk = 0x8000;
        for (let i = 0; i < arr.length; i += chunk) {
            bin += String.fromCharCode.apply(null, arr.subarray(i, i + chunk));
        }
        return btoa(bin);
    }

    function b64ToBytes(b64) {
        const bin = atob(String(b64 || '').trim());
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) {
            out[i] = bin.charCodeAt(i);
        }
        return out;
    }

    const enc = new TextEncoder();
    const dec = new TextDecoder();

    function evaluatePasswordStrength(password) {
        const s = String(password || '');
        const len = s.length;
        const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9\s]/].filter((rx) => rx.test(s)).length;
        const hasSpaces = /\s/.test(s.trim());
        const pool = (/[a-z]/.test(s) ? 26 : 0) + (/[A-Z]/.test(s) ? 26 : 0) + (/\d/.test(s) ? 10 : 0) + (/[^a-zA-Z0-9]/.test(s) ? 33 : 0);
        const entropyBits = len > 0 && pool > 0 ? Math.round(len * Math.log2(pool)) : 0;
        if (len < MIN_PASSWORD_LEN) {
            return { label: `Too short (min ${MIN_PASSWORD_LEN})`, tier: 'weak', entropyBits, ok: false };
        }
        if (entropyBits >= 72 || (len >= 14 && (classes >= 3 || hasSpaces))) {
            return { label: `Bulletproof (~${entropyBits}b)`, tier: 'strong', entropyBits, ok: true };
        }
        if (entropyBits >= 56 && classes >= 2) {
            return { label: `Good (~${entropyBits}b)`, tier: 'good', entropyBits, ok: true };
        }
        return { label: `Fair (~${entropyBits}b · add symbols/length)`, tier: 'fair', entropyBits, ok: len >= MIN_PASSWORD_LEN };
    }

    async function deriveWrappingKey(password, saltBytes, iterations = PBKDF2_ITERATIONS, hashAlg = PBKDF2_HASH) {
        const c = getCrypto();
        const passKey = await c.subtle.importKey(
            'raw',
            enc.encode(String(password || '')),
            { name: 'PBKDF2' },
            false,
            ['deriveKey']
        );
        return c.subtle.deriveKey(
            { name: 'PBKDF2', salt: saltBytes, iterations, hash: hashAlg || 'SHA-256' },
            passKey,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
        );
    }

    async function generateVaultKeys(password, hint = '') {
        const pass = String(password || '');
        if (pass.length < MIN_PASSWORD_LEN) {
            throw new Error(`Vault password must be at least ${MIN_PASSWORD_LEN} characters for brute-force resistance.`);
        }
        const cleanHint = String(hint || '').trim().slice(0, 120);
        if (cleanHint && pass.length >= 4 && cleanHint.toLowerCase().includes(pass.toLowerCase())) {
            throw new Error('Password hint cannot contain your password.');
        }
        const c = getCrypto();
        const keyPair = await c.subtle.generateKey(
            {
                name: 'RSA-OAEP',
                modulusLength: 2048,
                publicExponent: new Uint8Array([1, 0, 1]),
                hash: 'SHA-256',
            },
            true,
            ['encrypt', 'decrypt']
        );
        const pubJwk = await c.subtle.exportKey('jwk', keyPair.publicKey);
        const privJwk = await c.subtle.exportKey('jwk', keyPair.privateKey);

        const salt = c.getRandomValues(new Uint8Array(16));
        const iv = c.getRandomValues(new Uint8Array(12));
        const wrapKey = await deriveWrappingKey(pass, salt, PBKDF2_ITERATIONS, PBKDF2_HASH);
        const ctBuf = await c.subtle.encrypt(
            { name: 'AES-GCM', iv },
            wrapKey,
            enc.encode(JSON.stringify(privJwk))
        );

        const runtimePrivKey = await c.subtle.importKey(
            'jwk',
            privJwk,
            { name: 'RSA-OAEP', hash: 'SHA-256' },
            false,
            ['decrypt']
        );

        return {
            pubJwk,
            encPriv: {
                salt: bytesToB64(salt),
                iv: bytesToB64(iv),
                ct: bytesToB64(ctBuf),
                iter: PBKDF2_ITERATIONS,
                hash: PBKDF2_HASH,
            },
            privKey: runtimePrivKey,
            hint: cleanHint,
        };
    }

    async function unwrapPrivateKey(encPriv, password) {
        if (!encPriv || !encPriv.salt || !encPriv.iv || !encPriv.ct) {
            throw new Error('Vault missing encrypted private key.');
        }
        const c = getCrypto();
        const wrapKey = await deriveWrappingKey(
            String(password || ''),
            b64ToBytes(encPriv.salt),
            Number(encPriv.iter) || 310000,
            encPriv.hash || 'SHA-256'
        );
        let privJson;
        try {
            const ptBuf = await c.subtle.decrypt(
                { name: 'AES-GCM', iv: b64ToBytes(encPriv.iv) },
                wrapKey,
                b64ToBytes(encPriv.ct)
            );
            privJson = JSON.parse(dec.decode(ptBuf));
        } catch (_) {
            throw new Error('Incorrect Vault password.');
        }
        return c.subtle.importKey(
            'jwk',
            privJson,
            { name: 'RSA-OAEP', hash: 'SHA-256' },
            false,
            ['decrypt']
        );
    }

    function openKeyDb() {
        return new Promise((resolve, reject) => {
            const idb = (typeof indexedDB !== 'undefined' && indexedDB) || (root && root.indexedDB);
            if (!idb) return resolve(null);
            try {
                const req = idb.open(IDB_NAME, 1);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(IDB_STORE)) {
                        db.createObjectStore(IDB_STORE);
                    }
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
            } catch (_) {
                resolve(null);
            }
        });
    }

    async function saveTrustedDevicePrivKey(gistId, privKey) {
        if (!gistId || !privKey) return false;
        const db = await openKeyDb();
        if (!db) return false;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(IDB_STORE, 'readwrite');
                tx.objectStore(IDB_STORE).put(privKey, String(gistId).trim());
                tx.oncomplete = () => { try { db.close(); } catch (_) {} resolve(true); };
                tx.onerror = () => { try { db.close(); } catch (_) {} resolve(false); };
            } catch (_) {
                resolve(false);
            }
        });
    }

    async function loadTrustedDevicePrivKey(gistId) {
        if (!gistId) return null;
        const db = await openKeyDb();
        if (!db) return null;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(IDB_STORE, 'readonly');
                const req = tx.objectStore(IDB_STORE).get(String(gistId).trim());
                req.onsuccess = () => { try { db.close(); } catch (_) {} resolve(req.result || null); };
                req.onerror = () => { try { db.close(); } catch (_) {} resolve(null); };
            } catch (_) {
                resolve(null);
            }
        });
    }

    async function clearTrustedDevicePrivKey(gistId = '') {
        const db = await openKeyDb();
        if (!db) return false;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(IDB_STORE, 'readwrite');
                const st = tx.objectStore(IDB_STORE);
                if (gistId) st.delete(String(gistId).trim());
                else st.clear();
                tx.oncomplete = () => { try { db.close(); } catch (_) {} resolve(true); };
                tx.onerror = () => { try { db.close(); } catch (_) {} resolve(false); };
            } catch (_) {
                resolve(false);
            }
        });
    }

    /**
     * Public-key-only encryption: NO password needed.
     * Filters out `liveIp` if provided so active live IP is never sealed into cloud storage.
     */
    async function sealPayload(pubJwk, payloadObj, liveIp = '') {
        if (!pubJwk || !pubJwk.n || !pubJwk.e) {
            throw new Error('Missing Vault public key.');
        }
        const c = getCrypto();
        const cleanPayload = sanitizePayload(payloadObj, liveIp);
        const pubKey = await c.subtle.importKey(
            'jwk',
            pubJwk,
            { name: 'RSA-OAEP', hash: 'SHA-256' },
            false,
            ['encrypt']
        );
        const aesKey = await c.subtle.generateKey(
            { name: 'AES-GCM', length: 256 },
            true,
            ['encrypt', 'decrypt']
        );
        const iv = c.getRandomValues(new Uint8Array(12));
        const ctBuf = await c.subtle.encrypt(
            { name: 'AES-GCM', iv },
            aesKey,
            enc.encode(JSON.stringify(cleanPayload))
        );
        const rawAes = await c.subtle.exportKey('raw', aesKey);
        const ekBuf = await c.subtle.encrypt(
            { name: 'RSA-OAEP' },
            pubKey,
            rawAes
        );
        return {
            v: 1,
            ek: bytesToB64(ekBuf),
            iv: bytesToB64(iv),
            ct: bytesToB64(ctBuf),
            ts: Date.now(),
        };
    }

    async function openPayload(privKey, envelope) {
        if (!privKey) throw new Error('Vault is locked.');
        if (!envelope || !envelope.ek || !envelope.iv || !envelope.ct) return null;
        const c = getCrypto();
        const rawAes = await c.subtle.decrypt(
            { name: 'RSA-OAEP' },
            privKey,
            b64ToBytes(envelope.ek)
        );
        const aesKey = await c.subtle.importKey(
            'raw',
            rawAes,
            { name: 'AES-GCM' },
            false,
            ['decrypt']
        );
        const ptBuf = await c.subtle.decrypt(
            { name: 'AES-GCM', iv: b64ToBytes(envelope.iv) },
            aesKey,
            b64ToBytes(envelope.ct)
        );
        return JSON.parse(dec.decode(ptBuf));
    }

    function sanitizePayload(payloadObj, liveIp = '') {
        const live = String(liveIp || '').trim();
        const ips = [];
        const ipSeen = new Set();
        for (const item of ((payloadObj && payloadObj.ips) || [])) {
            const ip = String(typeof item === 'string' ? item : (item && item.ip) || '').trim();
            if (!ip || ip === live || ipSeen.has(ip)) continue;
            ipSeen.add(ip);
            ips.push({
                ip,
                ports: (item && item.ports) || '22,3389',
                desc: (item && item.desc) || 'Retired IP',
                seenAt: Number(item && item.seenAt) || Date.now(),
                retiredAt: Number(item && item.retiredAt) || Date.now(),
            });
        }
        const cidrs = [];
        const cidrSeen = new Set();
        for (const item of ((payloadObj && payloadObj.cidrs) || [])) {
            const cidr = String(typeof item === 'string' ? item : (item && item.cidr) || '').trim();
            if (!cidr || cidrSeen.has(cidr)) continue;
            cidrSeen.add(cidr);
            cidrs.push({
                cidr,
                ports: (item && item.ports) || '22,3389',
                desc: (item && item.desc) || 'Archived CIDR',
                archivedAt: Number(item && item.archivedAt) || Date.now(),
            });
        }
        return { ips, cidrs };
    }

    function mergeVaultRecords(recordsList, liveIpToExclude = '') {
        const live = String(liveIpToExclude || '').trim();
        const ipMap = new Map();
        const cidrMap = new Map();

        for (const rec of (recordsList || [])) {
            if (!rec || typeof rec !== 'object') continue;
            for (const item of (rec.ips || [])) {
                const ip = String(typeof item === 'string' ? item : (item && item.ip) || '').trim();
                if (!ip || ip === live) continue;
                const prev = ipMap.get(ip);
                const seenAt = Number(item && item.seenAt) || Date.now();
                const retiredAt = Number(item && item.retiredAt) || seenAt;
                if (!prev) {
                    ipMap.set(ip, {
                        ip,
                        ports: (item && item.ports) || '22,3389',
                        desc: (item && item.desc) || 'Retired IP',
                        seenAt,
                        retiredAt,
                    });
                } else {
                    prev.seenAt = Math.min(prev.seenAt, seenAt);
                    prev.retiredAt = Math.max(prev.retiredAt, retiredAt);
                    if (!prev.desc && item && item.desc) prev.desc = item.desc;
                }
            }
            for (const item of (rec.cidrs || [])) {
                const cidr = String(typeof item === 'string' ? item : (item && item.cidr) || '').trim();
                if (!cidr) continue;
                const prev = cidrMap.get(cidr);
                const archivedAt = Number(item && item.archivedAt) || Date.now();
                if (!prev) {
                    cidrMap.set(cidr, {
                        cidr,
                        ports: (item && item.ports) || '22,3389',
                        desc: (item && item.desc) || 'Archived CIDR',
                        archivedAt,
                    });
                } else {
                    prev.archivedAt = Math.max(prev.archivedAt, archivedAt);
                    if (!prev.desc && item && item.desc) prev.desc = item.desc;
                }
            }
        }

        const ips = Array.from(ipMap.values()).sort((a, b) => b.retiredAt - a.retiredAt);
        const cidrs = Array.from(cidrMap.values()).sort((a, b) => b.archivedAt - a.archivedAt);
        return { ips, cidrs };
    }

    async function withGistWriteLock(cleanId, fn) {
        if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
            return navigator.locks.request(`tv_oci_vault_gist_${cleanId}`, fn);
        }
        return fn();
    }

    async function gistRequest(url, { method = 'GET', token = '', body = null } = {}) {
        const headers = { 'Accept': 'application/vnd.github+json' };
        if (token && String(token).trim()) {
            headers['Authorization'] = `Bearer ${String(token).trim()}`;
        }
        if (body !== null) {
            headers['Content-Type'] = 'application/json';
        }
        const res = await fetch(url, {
            method,
            headers,
            cache: 'no-store',
            body: body !== null ? JSON.stringify(body) : undefined,
        });
        if (!res.ok) {
            const errTxt = await res.text().catch(() => '');
            const err = new Error(`GitHub Gist HTTP ${res.status}${errTxt ? `: ${errTxt.slice(0, 120)}` : ''}`);
            err.status = res.status;
            throw err;
        }
        return res.json();
    }

    function parseVaultDocFromGist(gistJson) {
        const files = (gistJson && gistJson.files) || {};
        const fileObj = files[VAULT_FILENAME] || Object.values(files)[0];
        if (!fileObj || typeof fileObj.content !== 'string') return null;
        try {
            const parsed = JSON.parse(fileObj.content);
            if (!parsed || typeof parsed !== 'object' || !parsed.pubJwk || !parsed.encPriv) return null;
            return {
                version: 1,
                alg: parsed.alg || 'RSA-OAEP-256+A256GCM',
                hint: typeof parsed.hint === 'string' ? parsed.hint : '',
                pubJwk: parsed.pubJwk,
                encPriv: parsed.encPriv,
                baseBlob: parsed.baseBlob || null,
                sealedChunks: Array.isArray(parsed.sealedChunks) ? parsed.sealedChunks : [],
                updatedAt: Number(parsed.updatedAt) || Date.now(),
            };
        } catch (_) {
            return null;
        }
    }

    async function createGistVault({ password, hint = '', token, existingGistId = '', initialPayload = null, liveIp = '' }) {
        const tok = String(token || '').trim();
        if (!tok) throw new Error('GitHub PAT token is required to create or write a Vault Gist.');
        const keys = await generateVaultKeys(password, hint);
        const cleanInitial = sanitizePayload(initialPayload || { ips: [], cidrs: [] }, liveIp);
        const baseBlob = (cleanInitial.ips.length > 0 || cleanInitial.cidrs.length > 0)
            ? await sealPayload(keys.pubJwk, cleanInitial, liveIp)
            : null;
        const doc = {
            version: 1,
            alg: 'RSA-OAEP-256+A256GCM',
            hint: keys.hint,
            pubJwk: keys.pubJwk,
            encPriv: keys.encPriv,
            baseBlob,
            sealedChunks: [],
            updatedAt: Date.now(),
        };
        const cleanId = String(existingGistId || '').trim();
        const url = cleanId
            ? `https://api.github.com/gists/${encodeURIComponent(cleanId)}`
            : 'https://api.github.com/gists';
        const method = cleanId ? 'PATCH' : 'POST';
        const body = cleanId
            ? { files: { [VAULT_FILENAME]: { content: JSON.stringify(doc, null, 2) } } }
            : {
                description: 'TV OCI IP Guard — Hybrid Encrypted History Vault (Zero-Knowledge)',
                public: false,
                files: { [VAULT_FILENAME]: { content: JSON.stringify(doc, null, 2) } },
            };
        const res = await gistRequest(url, { method, token: tok, body });
        return {
            gistId: res.id || cleanId,
            pubJwk: keys.pubJwk,
            privKey: keys.privKey,
            hint: keys.hint,
            doc,
            ips: cleanInitial.ips,
            cidrs: cleanInitial.cidrs,
        };
    }

    async function fetchVaultHeader({ gistId, token = '' }) {
        const cleanId = String(gistId || '').trim();
        if (!cleanId) throw new Error('Vault Gist ID missing.');
        const gistJson = await gistRequest(`https://api.github.com/gists/${encodeURIComponent(cleanId)}?t=${Date.now()}`, {
            method: 'GET',
            token,
        });
        const doc = parseVaultDocFromGist(gistJson);
        if (!doc) throw new Error('Gist does not contain an initialized TV OCI Vault.');
        return doc;
    }

    /**
     * Openly encrypts newly retired IPs / archived CIDRs using ONLY `pubJwk` (no password required),
     * skipping `liveIp` unconditionally, and appends one sealed envelope to `sealedChunks`.
     */
    async function appendRetiredToGistVault({ gistId, token, cachedPubJwk = null, ipsToAdd = [], cidrsToAdd = [], liveIp = '' }) {
        const cleanId = String(gistId || '').trim();
        const tok = String(token || '').trim();
        if (!cleanId || !tok) throw new Error('Vault Gist ID and GitHub PAT required for cloud seal.');

        const safePayload = sanitizePayload({ ips: ipsToAdd, cidrs: cidrsToAdd }, liveIp);
        if (safePayload.ips.length === 0 && safePayload.cidrs.length === 0) {
            return { skipped: true, pushedIps: [], pushedCidrs: [], pendingCount: 0, pubJwk: cachedPubJwk };
        }

        return withGistWriteLock(cleanId, async () => {
            for (let attempt = 0; attempt < 3; attempt++) {
                const doc = await fetchVaultHeader({ gistId: cleanId, token: tok });
                const pubJwk = doc.pubJwk || cachedPubJwk;
                const sealed = await sealPayload(pubJwk, safePayload, liveIp);

                const nextChunks = [...(doc.sealedChunks || []), sealed];
                if (nextChunks.length > MAX_SEALED_CHUNKS) {
                    nextChunks.splice(0, nextChunks.length - MAX_SEALED_CHUNKS);
                }
                const nextDoc = {
                    ...doc,
                    pubJwk,
                    sealedChunks: nextChunks,
                    updatedAt: Date.now(),
                };
                try {
                    await gistRequest(`https://api.github.com/gists/${encodeURIComponent(cleanId)}`, {
                        method: 'PATCH',
                        token: tok,
                        body: { files: { [VAULT_FILENAME]: { content: JSON.stringify(nextDoc, null, 2) } } },
                    });
                    return {
                        skipped: false,
                        pushedIps: safePayload.ips.map((x) => x.ip),
                        pushedCidrs: safePayload.cidrs.map((x) => x.cidr),
                        pendingCount: nextChunks.length,
                        pubJwk,
                    };
                } catch (err) {
                    if (err && err.status === 409 && attempt < 2) {
                        await new Promise((r) => setTimeout(r, 350 + Math.floor(Math.random() * 350)));
                        continue;
                    }
                    throw err;
                }
            }
        });
    }

    /**
     * Unlocks vault in RAM using password, decrypts baseBlob + all sealedChunks, deduplicates & merges,
     * compacts back into 1 clean `baseBlob` (never storing `liveIp`), and clears `sealedChunks`.
     */
    async function unlockAndCompactGistVault({ gistId, token = '', password = '', cachedPrivKey = null, liveIp = '', extraRecords = [] }) {
        const cleanId = String(gistId || '').trim();
        if (!cleanId) throw new Error('Vault Gist ID missing.');
        return withGistWriteLock(cleanId, async () => {
            for (let attempt = 0; attempt < 3; attempt++) {
                const doc = await fetchVaultHeader({ gistId: cleanId, token });
                const privKey = cachedPrivKey || await unwrapPrivateKey(doc.encPriv, password);

                const records = [];
                if (doc.baseBlob) {
                    const b = await openPayload(privKey, doc.baseBlob);
                    if (b) records.push(b);
                }
                for (const chunk of (doc.sealedChunks || [])) {
                    const c = await openPayload(privKey, chunk);
                    if (c) records.push(c);
                }
                for (const ex of (extraRecords || [])) {
                    if (ex) records.push(ex);
                }

                const fullHistory = mergeVaultRecords(records, '');
                const compactForCloud = mergeVaultRecords([fullHistory], liveIp);
                let compacted = false;
                const needsCompact = (doc.sealedChunks || []).length > 0 || (extraRecords || []).length > 0 ||
                    (liveIp && fullHistory.ips.some((x) => x.ip === String(liveIp).trim()));
                if (needsCompact && token && String(token).trim()) {
                    const newBase = (compactForCloud.ips.length > 0 || compactForCloud.cidrs.length > 0)
                        ? await sealPayload(doc.pubJwk, compactForCloud, liveIp)
                        : null;
                    const nextDoc = {
                        ...doc,
                        baseBlob: newBase,
                        sealedChunks: [],
                        updatedAt: Date.now(),
                    };
                    try {
                        await gistRequest(`https://api.github.com/gists/${encodeURIComponent(cleanId)}`, {
                            method: 'PATCH',
                            token: String(token).trim(),
                            body: { files: { [VAULT_FILENAME]: { content: JSON.stringify(nextDoc, null, 2) } } },
                        });
                        compacted = true;
                    } catch (err) {
                        if (err && err.status === 409 && attempt < 2) {
                            await new Promise((r) => setTimeout(r, 350 + Math.floor(Math.random() * 350)));
                            continue;
                        }
                        throw err;
                    }
                }

                return {
                    privKey,
                    pubJwk: doc.pubJwk,
                    hint: doc.hint || '',
                    ips: fullHistory.ips,
                    cidrs: fullHistory.cidrs,
                    rawChunkCount: (doc.sealedChunks || []).length,
                    compacted,
                };
            }
        });
    }

    async function findVaultGistsByPat(token) {
        const tok = String(token || '').trim();
        if (!tok) throw new Error('GitHub PAT is required to search your account Gists.');
        const list = await gistRequest(`https://api.github.com/gists?per_page=100&t=${Date.now()}`, {
            method: 'GET',
            token: tok,
        });
        if (!Array.isArray(list)) return [];
        return list
            .filter((g) => g && g.id && g.files && Object.prototype.hasOwnProperty.call(g.files, VAULT_FILENAME))
            .map((g) => ({
                id: g.id,
                updatedAt: Date.parse(g.updated_at || g.created_at || '') || 0,
                description: String(g.description || '').trim(),
                isPublic: Boolean(g.public),
            }))
            .sort((a, b) => b.updatedAt - a.updatedAt);
    }

    root.TVOciIpVault = {
        VAULT_FILENAME,
        PBKDF2_ITERATIONS,
        PBKDF2_HASH,
        MIN_PASSWORD_LEN,
        evaluatePasswordStrength,
        generateVaultKeys,
        unwrapPrivateKey,
        sealPayload,
        openPayload,
        sanitizePayload,
        mergeVaultRecords,
        saveTrustedDevicePrivKey,
        loadTrustedDevicePrivKey,
        clearTrustedDevicePrivKey,
        createGistVault,
        fetchVaultHeader,
        findVaultGistsByPat,
        appendRetiredToGistVault,
        unlockAndCompactGistVault,
    };
})(typeof window !== 'undefined' ? window : globalThis);
