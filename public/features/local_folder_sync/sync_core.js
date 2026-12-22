/**
 * Pure filtering, metadata extraction, and diff helpers for TVLocalFolderSync.
 * Zero DOM / IndexedDB / browser globals (Node unit-testable).
 */
(function (root) {
    'use strict';

    var IGNORED_DIRS = {
        '.git': true,
        'node_modules': true,
        'pine': true,
        'archive': true,
        'dist': true,
        'build': true
    };

    var DEFAULT_IDS = {
        'SuperTrend_Custom@tv-basicstudies-1': true,
        '5_EMA_Crossover@tv-basicstudies-1': true,
        'SuperTrend_Strategy@tv-basicstudies-1': true
    };

    function shouldScanDir(name) {
        var n = String(name || '').trim();
        if (!n || n.charAt(0) === '.') return false;
        return !IGNORED_DIRS[n.toLowerCase()];
    }

    function shouldScanFile(name) {
        var n = String(name || '').trim();
        if (!n || n.charAt(0) === '.') return false;
        if (n.length <= 3 || n.slice(-3).toLowerCase() !== '.js') return false;
        return true;
    }

    function parseScriptMeta(code) {
        if (typeof code !== 'string' || !code.trim()) {
            return { ok: false, error: 'Empty file' };
        }
        try {
            var factory = new Function('PineJS', 'return (\n' + code + '\n);');
            var obj = factory({ Std: {} });
            if (!obj || typeof obj !== 'object') {
                return { ok: false, error: 'Script did not return an indicator/strategy object' };
            }
            var meta = obj.metainfo || {};
            var name = String(obj.name || meta.description || meta.name || '').trim();
            if (!name) {
                return { ok: false, error: 'Missing name or metainfo.description' };
            }
            var hasBuy = /this\.strategy\.buy|strategy\.buy|action\s*:\s*['"]BUY['"]/i.test(code);
            var hasSell = /this\.strategy\.sell|strategy\.sell|action\s*:\s*['"]SELL['"]/i.test(code);
            var hasClose = /action\s*:\s*['"](?:CLOSE|EXIT)['"]|this\.strategy\.(?:close|exit)/i.test(code);
            if ((hasBuy || hasSell) && !(hasBuy && hasSell) && !hasClose) {
                return { ok: false, error: 'Strategy must define both Buy and Sell (or Close/Exit) logic' };
            }
            return {
                ok: true,
                name: name,
                id: String(meta.id || ''),
                description: String(meta.description || name),
                version: String(obj.version || meta.version || ''),
                isStrategy: Boolean((hasBuy && hasSell) || ((hasBuy || hasSell) && hasClose))
            };
        } catch (err) {
            return { ok: false, error: err && err.message ? err.message : String(err) };
        }
    }

    function isRemoteOrDefaultId(id, remoteIndicators) {
        var raw = String(id || '').trim();
        if (!raw) return false;
        if (DEFAULT_IDS[raw]) return true;
        var base = raw.split('@')[0];
        var remote = remoteIndicators && typeof remoteIndicators === 'object' ? remoteIndicators : {};
        var keys = Object.keys(remote);
        for (var i = 0; i < keys.length; i++) {
            var rec = remote[keys[i]];
            if (!rec || !rec.id) continue;
            if (rec.id === raw || String(rec.id).split('@')[0] === base) return true;
        }
        return false;
    }

    function findExistingKey(name, id, existingStore) {
        if (!existingStore || typeof existingStore !== 'object') return null;
        if (Object.prototype.hasOwnProperty.call(existingStore, name)) return name;
        // Fallback: match by exact metainfo.id inside stored script text (handles versioned renames)
        if (!id) return null;
        var base = id.replace(/['"]/g, '');
        var keys = Object.keys(existingStore);
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            var src = String(existingStore[k] || '');
            if (src.indexOf(base) >= 0) return k;
        }
        return null;
    }

    function extractMetaId(code) {
        if (typeof code !== 'string') return '';
        var m = code.match(/\bid\s*:\s*["']([^"']*@tv-basicstudies[^"']*)["']/);
        return m && m[1] ? m[1].trim() : '';
    }

    function injectMetaId(code, newId) {
        if (typeof code !== 'string' || !newId) return code;
        if (/\bid\s*:\s*["'][^"']*@tv-basicstudies[^"']*["']/.test(code)) {
            return code.replace(/\bid\s*:\s*["'][^"']*@tv-basicstudies[^"']*["']/, 'id: "' + newId + '"');
        }
        return code;
    }

    /**
     * Diff scanned files against current TVLocalStore contents.
     * Preserves any existing stored metainfo.id (e.g. *_Local_* IDs bound to saved chart layouts)
     * so reloading after Local Folder Sync NEVER drops indicators from the chart!
     * entries: [{ relPath, name, lastModified, size, code }]
     * Returns { changed: [...], skipped: number, errors: [...] }
     */
    function diffFiles(entries, existingStore, remoteIndicators) {
        var list = Array.isArray(entries) ? entries : [];
        var store = existingStore && typeof existingStore === 'object' ? existingStore : {};
        var changed = [];
        var errors = [];
        var skipped = 0;

        for (var i = 0; i < list.length; i++) {
            var entry = list[i];
            if (!entry || typeof entry.code !== 'string') continue;
            var meta = parseScriptMeta(entry.code);
            if (!meta.ok) {
                errors.push({ relPath: entry.relPath || entry.name, error: meta.error });
                continue;
            }
            if (isRemoteOrDefaultId(meta.id, remoteIndicators)) {
                skipped++;
                continue;
            }
            var existingKey = findExistingKey(meta.name, meta.id, store);
            var effectiveCode = entry.code;
            var effectiveId = meta.id;
            if (existingKey && store[existingKey]) {
                var storedId = extractMetaId(store[existingKey]);
                if (storedId && storedId !== meta.id) {
                    effectiveCode = injectMetaId(entry.code, storedId);
                    effectiveId = storedId;
                }
            }
            if (existingKey && store[existingKey] === effectiveCode) {
                skipped++;
                continue;
            }
            changed.push({
                relPath: entry.relPath || entry.name,
                name: meta.name,
                existingName: existingKey || null,
                id: effectiveId,
                version: meta.version,
                isStrategy: meta.isStrategy,
                lastModified: entry.lastModified || 0,
                size: entry.size || effectiveCode.length,
                code: effectiveCode
            });
        }
        return { changed: changed, skipped: skipped, errors: errors };
    }

    function formatSig(items) {
        var arr = Array.isArray(items) ? items : [];
        return arr.map(function (it) {
            return (it.relPath || '') + '|' + (it.lastModified || 0) + '|' + (it.size || 0);
        }).sort().join('\n');
    }

    var api = {
        shouldScanDir: shouldScanDir,
        shouldScanFile: shouldScanFile,
        parseScriptMeta: parseScriptMeta,
        isRemoteOrDefaultId: isRemoteOrDefaultId,
        findExistingKey: findExistingKey,
        extractMetaId: extractMetaId,
        injectMetaId: injectMetaId,
        diffFiles: diffFiles,
        formatSig: formatSig
    };
    if (root) root.TVLocalFolderSyncCore = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
