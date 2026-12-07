/**
 * OCI IP Guard — Hybrid Public-Key Encrypted Vault (WebCrypto + Secret GitHub Gist)
 * - Open encryption (NO password needed): seals retired IPs & archived CIDRs using RSA-OAEP pubJwk + AES-256-GCM.
 * - Password-only read: private key stays wrapped with PBKDF2-SHA256 (310k iter) + AES-256-GCM; unlocked strictly in RAM.
 * - Lag-by-1 invariant: NEVER encrypts or uploads the active live IP (`liveIp`) until it rotates out.
 * - Deduplication: tracks synced retired items per browser + compacts & deduplicates all sealed chunks on unlock.
 */
(function (root) {
    'use strict';

    if (root.TVOciIpVault) return;

    const VAULT_FILENAME = 'tv_oci_vault_v1.json';
    const PBKDF2_ITERATIONS = 310000;
    const MAX_SEALED_CHUNKS = 50;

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

    async function deriveWrappingKey(password, saltBytes, iterations = PBKDF2_ITERATIONS) {
        const c = getCrypto();
        const passKey = await c.subtle.importKey(
            'raw',
            enc.encode(String(password || '')),
            { name: 'PBKDF2' },
            false,
            ['deriveKey']
        );
        return c.subtle.deriveKey(
            { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
            passKey,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
        );
    }

    async function generateVaultKeys(password) {
        const pass = String(password || '');
        if (pass.length < 6) {
            throw new Error('Vault password must be at least 6 characters.');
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
        const wrapKey = await deriveWrappingKey(pass, salt, PBKDF2_ITERATIONS);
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
            },
            privKey: runtimePrivKey,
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
            Number(encPriv.iter) || PBKDF2_ITERATIONS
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
            throw new Error(`GitHub Gist HTTP ${res.status}${errTxt ? `: ${errTxt.slice(0, 120)}` : ''}`);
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

    async function createGistVault({ password, token, existingGistId = '', initialPayload = null, liveIp = '' }) {
        const tok = String(token || '').trim();
        if (!tok) throw new Error('GitHub PAT token is required to create or write a Vault Gist.');
        const keys = await generateVaultKeys(password);
        const cleanInitial = sanitizePayload(initialPayload || { ips: [], cidrs: [] }, liveIp);
        const baseBlob = (cleanInitial.ips.length > 0 || cleanInitial.cidrs.length > 0)
            ? await sealPayload(keys.pubJwk, cleanInitial, liveIp)
            : null;
        const doc = {
            version: 1,
            alg: 'RSA-OAEP-256+A256GCM',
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
    }

    /**
     * Unlocks vault in RAM using password, decrypts baseBlob + all sealedChunks, deduplicates & merges,
     * compacts back into 1 clean `baseBlob` (never storing `liveIp`), and clears `sealedChunks`.
     */
    async function unlockAndCompactGistVault({ gistId, token = '', password, liveIp = '', extraRecords = [] }) {
        const cleanId = String(gistId || '').trim();
        if (!cleanId) throw new Error('Vault Gist ID missing.');
        const doc = await fetchVaultHeader({ gistId: cleanId, token });
        const privKey = await unwrapPrivateKey(doc.encPriv, password);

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
            await gistRequest(`https://api.github.com/gists/${encodeURIComponent(cleanId)}`, {
                method: 'PATCH',
                token: String(token).trim(),
                body: { files: { [VAULT_FILENAME]: { content: JSON.stringify(nextDoc, null, 2) } } },
            });
            compacted = true;
        }

        return {
            privKey,
            pubJwk: doc.pubJwk,
            ips: fullHistory.ips,
            cidrs: fullHistory.cidrs,
            rawChunkCount: (doc.sealedChunks || []).length,
            compacted,
        };
    }

    root.TVOciIpVault = {
        VAULT_FILENAME,
        generateVaultKeys,
        unwrapPrivateKey,
        sealPayload,
        openPayload,
        sanitizePayload,
        mergeVaultRecords,
        createGistVault,
        fetchVaultHeader,
        appendRetiredToGistVault,
        unlockAndCompactGistVault,
    };
})(typeof window !== 'undefined' ? window : globalThis);
