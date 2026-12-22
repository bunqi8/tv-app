/**
 * Zero-server local folder sync for custom indicators & strategies.
 * Uses Chromium File System Access API (Brave/Chrome) + IndexedDB handle persistence
 * so editing /mac/tv/local-indicators/*.js updates TVLocalStore with 1 click or Auto-Watch.
 */
(function (root) {
    'use strict';

    var DB_NAME = 'tv_local_folder_sync_db';
    var DB_STORE = 'handles';
    var HANDLE_KEY = 'local_indicators_dir';
    var PREFS_KEY = 'tv_local_folder_sync_prefs';
    var WATCH_MS = 2000;
    var VER = '20261223lfs5';
    var BRAVE_FLAG_URL = 'brave://flags/#file-system-access-api';

    var _core = root.TVLocalFolderSyncCore || null;
    var _corePromise = null;
    var _watchTimer = null;
    var _lastSig = '';
    var _lastFiles = [];
    var _lastErrors = [];
    var _lastSyncAt = 0;
    var _lastFolderName = '';
    var _syncing = false;
    var _modalEl = null;

    function ensureCore() {
        if (_core) return Promise.resolve(_core);
        if (root.TVLocalFolderSyncCore) { _core = root.TVLocalFolderSyncCore; return Promise.resolve(_core); }
        if (_corePromise) return _corePromise;
        _corePromise = (typeof root.TVLazyLoadFeature === 'function'
            ? root.TVLazyLoadFeature('features/local_folder_sync/sync_core.js?v=' + VER, { immediate: true })
            : Promise.reject(new Error('Loader unavailable'))
        ).then(function () {
            _core = root.TVLocalFolderSyncCore;
            return _core;
        });
        return _corePromise;
    }

    function readPrefs() {
        try {
            var p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
            return { autoWatch: p.autoWatch !== false, autoReload: Boolean(p.autoReload) };
        } catch (_) {
            return { autoWatch: true, autoReload: false };
        }
    }

    function savePrefs(next) {
        try {
            var cur = JSON.stringify({ autoWatch: Boolean(next.autoWatch), autoReload: Boolean(next.autoReload) });
            if (localStorage.getItem(PREFS_KEY) !== cur) localStorage.setItem(PREFS_KEY, cur);
        } catch (_) {}
    }

    function openDb() {
        return new Promise(function (resolve, reject) {
            if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB unavailable')); return; }
            var req = indexedDB.open(DB_NAME, 1);
            req.onupgradeneeded = function () {
                var db = req.result;
                if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
            };
            req.onsuccess = function () { resolve(req.result); };
            req.onerror = function () { reject(req.error || new Error('IDB open failed')); };
        });
    }

    function getHandle() {
        return openDb().then(function (db) {
            return new Promise(function (resolve) {
                var tx = db.transaction(DB_STORE, 'readonly');
                var req = tx.objectStore(DB_STORE).get(HANDLE_KEY);
                req.onsuccess = function () { db.close(); resolve(req.result || null); };
                req.onerror = function () { db.close(); resolve(null); };
            });
        }).catch(function () { return null; });
    }

    function setHandle(handle) {
        return openDb().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(DB_STORE, 'readwrite');
                if (handle) tx.objectStore(DB_STORE).put(handle, HANDLE_KEY);
                else tx.objectStore(DB_STORE).delete(HANDLE_KEY);
                tx.oncomplete = function () { db.close(); resolve(true); };
                tx.onerror = function () { db.close(); reject(tx.error); };
            });
        });
    }

    function toast(msg, actionLabel, onAction) {
        var existing = document.getElementById('tv-lfs-toast');
        if (existing) existing.remove();
        var el = document.createElement('div');
        el.id = 'tv-lfs-toast';
        el.style.cssText = 'position:fixed;bottom:24px;right:24px;z-index:2147483640;display:flex;align-items:center;gap:10px;padding:10px 14px;border-radius:8px;background:#1e222d;color:#f8fafc;font:600 12.5px/1.35 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.35);border:1px solid rgba(148,163,184,.3);max-width:420px;';
        var span = document.createElement('span');
        span.textContent = msg;
        el.appendChild(span);
        if (actionLabel && typeof onAction === 'function') {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = actionLabel;
            btn.style.cssText = 'background:#2962ff;color:#fff;border:none;border-radius:5px;padding:5px 10px;font:700 11.5px sans-serif;cursor:pointer;white-space:nowrap;';
            btn.onclick = function () { el.remove(); onAction(); };
            el.appendChild(btn);
        }
        var close = document.createElement('button');
        close.type = 'button';
        close.textContent = '×';
        close.style.cssText = 'background:transparent;color:#94a3b8;border:none;font-size:16px;cursor:pointer;padding:0 2px;';
        close.onclick = function () { el.remove(); };
        el.appendChild(close);
        document.body.appendChild(el);
        setTimeout(function () { if (el.isConnected) el.remove(); }, actionLabel ? 10000 : 4000);
    }

    function updateToolbarDot(status) {
        var dot = document.getElementById('tv-local-folder-dot');
        if (!dot) return;
        dot.style.background = status === 'granted' ? '#089981' : (status === 'prompt' ? '#f59e0b' : 'transparent');
        dot.style.display = (status === 'granted' || status === 'prompt') ? 'inline-block' : 'none';
    }

    async function collectEntries(dirHandle, core, prefix, depth, out) {
        if (depth > 2) return;
        for await (var pair of dirHandle.entries()) {
            var name = pair[0], entry = pair[1];
            var rel = prefix ? (prefix + '/' + name) : name;
            if (entry.kind === 'directory') {
                if (core.shouldScanDir(name)) await collectEntries(entry, core, rel, depth + 1, out);
            } else if (entry.kind === 'file' && core.shouldScanFile(name)) {
                var file = await entry.getFile();
                out.push({ relPath: rel, name: name, lastModified: file.lastModified || 0, size: file.size || 0, file: file });
            }
        }
    }

    async function syncNow(opts) {
        var o = opts || {};
        if (_syncing) return { ok: false, reason: 'busy' };
        _syncing = true;
        try {
            var core = await ensureCore();
            var handle = await getHandle();
            if (!handle) {
                updateToolbarDot('none');
                if (o.interactive) toast('No local folder linked yet. Click "Link Folder" first.');
                return { ok: false, reason: 'unlinked' };
            }
            var perm = await handle.queryPermission({ mode: 'read' });
            if (perm !== 'granted') {
                if (!o.interactive) {
                    updateToolbarDot('prompt');
                    return { ok: false, reason: 'permission' };
                }
                perm = await handle.requestPermission({ mode: 'read' });
                if (perm !== 'granted') {
                    updateToolbarDot('prompt');
                    return { ok: false, reason: 'denied' };
                }
            }
            updateToolbarDot('granted');

            var scanned = [];
            await collectEntries(handle, core, '', 0, scanned);
            var sig = core.formatSig(scanned);
            if (!o.force && sig === _lastSig && _lastSig !== '') {
                return { ok: true, updated: [], skipped: scanned.length, errors: _lastErrors };
            }

            var withCode = [];
            for (var i = 0; i < scanned.length; i++) {
                withCode.push({
                    relPath: scanned[i].relPath,
                    name: scanned[i].name,
                    lastModified: scanned[i].lastModified,
                    size: scanned[i].size,
                    code: await scanned[i].file.text()
                });
            }
            return applySyncedEntries(withCode, sig, core, o);
        } catch (err) {
            if (o.interactive) toast('Local folder sync failed: ' + (err && err.message ? err.message : err));
            return { ok: false, error: err && err.message ? err.message : String(err) };
        } finally {
            _syncing = false;
        }
    }

    function applySyncedEntries(withCode, sig, core, o) {
        var store = (root.TVLocalStore && typeof root.TVLocalStore.getIndicators === 'function')
            ? root.TVLocalStore.getIndicators()
            : {};
        var remote = (root.ScriptRepoManager && root.ScriptRepoManager.remoteIndicators) || {};
        var diff = core.diffFiles(withCode, store, remote);

        _lastSig = sig;
        _lastSyncAt = Date.now();
        _lastErrors = diff.errors;
        _lastFiles = withCode.map(function (f) {
            var m = core.parseScriptMeta(f.code);
            return {
                relPath: f.relPath,
                name: m.ok ? m.name : f.name,
                version: m.ok ? m.version : '',
                ok: m.ok,
                error: m.ok ? '' : m.error,
                lastModified: f.lastModified
            };
        });

        var updated = [], failed = [];
        if (diff.changed.length > 0 && root.TVLocalStore && typeof root.TVLocalStore.saveIndicator === 'function') {
            for (var c = 0; c < diff.changed.length; c++) {
                var item = diff.changed[c];
                try {
                    root.TVLocalStore.saveIndicator(item.name, item.code, item.existingName);
                    updated.push(item.name);
                } catch (e) {
                    var errMsg = (e && e.message) ? e.message : String(e || 'Save failed');
                    failed.push(item.name + ': ' + errMsg);
                    diff.errors.push({ file: item.relPath || item.name, error: errMsg });
                }
            }
            if (updated.length > 0) {
                try {
                    root.dispatchEvent(new CustomEvent('tv:localFolderSynced', { detail: { updated: updated, errors: diff.errors } }));
                } catch (_) {}
            }
        }

        var flushAndReload = function () {
            (typeof root.__tvFlushChartSave === 'function' ? root.__tvFlushChartSave(700) : Promise.resolve())
                .finally(function () { location.reload(); });
        };

        if (failed.length > 0) {
            toast('Failed to save ' + failed.length + ' script(s): ' + failed[0]);
        }
        if (updated.length > 0) {
            var prefs = readPrefs();
            var summary = 'Synced ' + updated.length + ' local script' + (updated.length > 1 ? 's' : '') + ': ' + updated.join(', ');
            if (prefs.autoReload && failed.length === 0) {
                toast(summary + ' — Reloading...');
                setTimeout(flushAndReload, 250);
            } else {
                toast(summary, 'Reload chart', flushAndReload);
            }
        } else if (failed.length === 0 && o && o.interactive) {
            toast(diff.errors.length
                ? ('Up to date (' + diff.errors.length + ' error' + (diff.errors.length > 1 ? 's' : '') + ')')
                : ('All ' + diff.skipped + ' local scripts already up to date.'));
        }
        if (_modalEl && _modalEl.isConnected) renderPanelBody();
        return { ok: true, updated: updated, skipped: diff.skipped, errors: diff.errors };
    }

    function pickFallbackFolder() {
        var inp = document.createElement('input');
        inp.type = 'file';
        inp.multiple = true;
        inp.accept = '.js';
        inp.setAttribute('webkitdirectory', '');
        inp.setAttribute('directory', '');
        inp.style.display = 'none';
        inp.onchange = async function () {
            try {
                var core = await ensureCore();
                var files = Array.from(inp.files || []);
                if (files.length && files[0].webkitRelativePath) {
                    _lastFolderName = String(files[0].webkitRelativePath).replace(/\\/g, '/').split('/')[0] || '';
                }
                var withCode = [];
                for (var i = 0; i < files.length; i++) {
                    var f = files[i];
                    var rel = String(f.webkitRelativePath || f.name).replace(/\\/g, '/');
                    var parts = rel.split('/');
                    var dirParts = parts.slice(1, -1); // ignore root folder name
                    if (dirParts.length > 2) continue;
                    var skip = false;
                    for (var d = 0; d < dirParts.length; d++) {
                        if (!core.shouldScanDir(dirParts[d])) { skip = true; break; }
                    }
                    if (skip || !core.shouldScanFile(f.name)) continue;
                    withCode.push({
                        relPath: parts.slice(1).join('/') || f.name,
                        name: f.name,
                        lastModified: f.lastModified || 0,
                        size: f.size || 0,
                        code: await f.text()
                    });
                }
                applySyncedEntries(withCode, core.formatSig(withCode), core, { interactive: true });
            } catch (err) {
                toast('Folder import failed: ' + (err && err.message ? err.message : err));
            } finally {
                inp.remove();
            }
        };
        document.body.appendChild(inp);
        inp.click();
    }

    function stopWatch() {
        if (_watchTimer) { clearInterval(_watchTimer); _watchTimer = null; }
    }

    function startWatch() {
        stopWatch();
        if (!readPrefs().autoWatch) return;
        _watchTimer = setInterval(function () {
            if (document.hidden || _syncing) return;
            syncNow({ interactive: false, force: false });
        }, WATCH_MS);
    }

    async function linkFolder() {
        if (typeof root.showDirectoryPicker !== 'function') {
            pickFallbackFolder();
            return;
        }
        try {
            var handle = await root.showDirectoryPicker({ id: 'tv-local-indicators', mode: 'read' });
            await setHandle(handle);
            try { localStorage.setItem('tv_local_folder_linked', '1'); } catch (_) {}
            _lastSig = '';
            await syncNow({ interactive: true, force: true });
            startWatch();
            if (_modalEl && _modalEl.isConnected) renderPanelBody();
        } catch (err) {
            if (err && err.name !== 'AbortError') toast('Folder link cancelled: ' + err.message);
        }
    }

    async function unlinkFolder() {
        stopWatch();
        await setHandle(null);
        try { localStorage.removeItem('tv_local_folder_linked'); } catch (_) {}
        _lastSig = '';
        _lastFiles = [];
        _lastErrors = [];
        updateToolbarDot('none');
        toast('Local folder unlinked.');
        if (_modalEl && _modalEl.isConnected) renderPanelBody();
    }

    async function renderPanelBody() {
        if (!_modalEl) return;
        var body = _modalEl.querySelector('#tv-lfs-body');
        if (!body) return;
        var hasFsApi = typeof root.showDirectoryPicker === 'function';
        var handle = await getHandle();
        var perm = handle ? await handle.queryPermission({ mode: 'read' }) : 'none';
        var prefs = readPrefs();
        updateToolbarDot(handle ? (perm === 'granted' ? 'granted' : 'prompt') : 'none');

        var badgeBg, badgeFg, badgeTxt, folderLabel;
        if (handle) {
            badgeBg = perm === 'granted' ? '#dcfce7' : '#fef3c7';
            badgeFg = perm === 'granted' ? '#166534' : '#92400e';
            badgeTxt = perm === 'granted' ? 'Live Watch' : 'Needs Click';
            folderLabel = '📁 ' + handle.name;
        } else if (!hasFsApi) {
            badgeBg = '#e0f2fe';
            badgeFg = '#075985';
            badgeTxt = 'Import Mode';
            folderLabel = _lastFolderName ? ('📁 ' + _lastFolderName) : 'One-Click Folder Import';
        } else {
            badgeBg = '#f1f5f9';
            badgeFg = '#475569';
            badgeTxt = 'Not Linked';
            folderLabel = 'No folder selected';
        }
        var lastTxt = _lastSyncAt
            ? ((handle ? 'Last checked ' : 'Last imported ') + new Date(_lastSyncAt).toLocaleTimeString())
            : (hasFsApi ? 'Pick your folder once for automatic 2s sync' : 'Opens Finder to import all changed .js files at once');

        var rowsHtml = _lastFiles.length === 0
            ? '<div style="padding:14px;color:#64748b;font-size:12px;text-align:center;">' + (hasFsApi ? 'Link <code>/mac/tv/local-indicators</code> once to sync edits automatically.' : 'Click <b>Pick Folder to Import</b> and choose <code>local-indicators</code> to update all changed <code>.js</code> scripts at once.') + '</div>'
            : _lastFiles.map(function (f) {
                var errHtml = f.ok ? '' : ('<div style="color:#dc2626;font-size:11px;margin-top:2px;">' + escapeHtml(f.error) + '</div>');
                var verHtml = f.version ? ('<span style="color:#64748b;font-size:11px;margin-left:6px;">v' + escapeHtml(f.version) + '</span>') : '';
                return '<div style="padding:8px 10px;border-bottom:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">'
                    + '<div><div style="font-weight:600;color:#0f172a;font-size:12.5px;">' + escapeHtml(f.name) + verHtml + '</div>'
                    + '<div style="color:#64748b;font-size:11px;">' + escapeHtml(f.relPath) + '</div>' + errHtml + '</div>'
                    + '<span style="font-size:10.5px;font-weight:700;padding:2px 6px;border-radius:999px;background:' + (f.ok ? '#dcfce7' : '#fee2e2') + ';color:' + (f.ok ? '#166534' : '#991b1b') + ';">' + (f.ok ? 'OK' : 'ERR') + '</span>'
                    + '</div>';
            }).join('');

        var braveHint = hasFsApi ? '' : ''
            + '<div style="margin-bottom:10px;padding:9px 10px;border-radius:7px;background:#fffbeb;border:1px solid #fde68a;color:#92400e;font-size:11.5px;line-height:1.45;">'
            +   '<div><b>Why Finder opens:</b> Brave blocks remembering folders by default. For true <b>0-dialog 2s Auto-Watch</b>, enable this flag and relaunch Brave:</div>'
            +   '<div style="display:flex;align-items:center;gap:6px;margin-top:6px;">'
            +     '<code style="flex:1;padding:3px 6px;border-radius:4px;background:#fef3c7;color:#78350f;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + BRAVE_FLAG_URL + '</code>'
            +     '<button id="tv-lfs-copy-flag" type="button" style="padding:3px 8px;border-radius:4px;border:1px solid #d97706;background:#fff;color:#92400e;font-weight:700;font-size:11px;cursor:pointer;white-space:nowrap;">Copy URL</button>'
            +   '</div>'
            + '</div>';

        var watchDisabled = !hasFsApi;
        var watchLabelStyle = 'display:flex;align-items:center;gap:6px;' + (watchDisabled ? 'opacity:0.5;cursor:not-allowed;' : 'cursor:pointer;');
        body.innerHTML = ''
            + '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px 12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;margin-bottom:12px;">'
            +   '<div><div style="font-weight:700;color:#0f172a;font-size:13px;">' + escapeHtml(folderLabel) + '</div>'
            +   '<div style="color:#64748b;font-size:11px;">' + escapeHtml(lastTxt) + '</div></div>'
            +   '<span style="font-size:11px;font-weight:700;padding:3px 9px;border-radius:999px;background:' + badgeBg + ';color:' + badgeFg + ';white-space:nowrap;">' + badgeTxt + '</span>'
            + '</div>'
            + braveHint
            + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">'
            +   '<button id="tv-lfs-link" type="button" style="flex:1;padding:8px 12px;border-radius:6px;border:none;background:#2962ff;color:#fff;font-weight:700;font-size:12.5px;cursor:pointer;">' + (handle ? 'Change Folder' : (hasFsApi ? 'Link Folder' : 'Pick Folder to Import')) + '</button>'
            +   (handle ? '<button id="tv-lfs-sync" type="button" style="flex:1;padding:8px 12px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;font-weight:700;font-size:12.5px;cursor:pointer;">Sync Now</button>' : '')
            +   (handle ? '<button id="tv-lfs-unlink" type="button" style="padding:8px 10px;border-radius:6px;border:1px solid #fecaca;background:#fff;color:#dc2626;font-weight:600;font-size:12px;cursor:pointer;">Unlink</button>' : '')
            + '</div>'
            + '<div style="display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:#334155;margin-bottom:12px;">'
            +   '<label style="' + watchLabelStyle + '"><input id="tv-lfs-watch" type="checkbox"' + (prefs.autoWatch && !watchDisabled ? ' checked' : '') + (watchDisabled ? ' disabled' : '') + '> Auto-watch (2s)' + (watchDisabled ? ' · needs flag' : '') + '</label>'
            +   '<label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input id="tv-lfs-reload" type="checkbox"' + (prefs.autoReload ? ' checked' : '') + '> Auto-reload on change</label>'
            + '</div>'
            + '<div style="border:1px solid #e2e8f0;border-radius:8px;max-height:240px;overflow-y:auto;background:#fff;">' + rowsHtml + '</div>'
            + '<div style="margin-top:8px;color:#64748b;font-size:11px;line-height:1.4;">100% local in Brave — no server, no token, no upload. Updates only changed <code>.js</code> files (skips <code>.git</code> &amp; <code>pine/</code>).</div>';

        var copyBtn = body.querySelector('#tv-lfs-copy-flag');
        if (copyBtn) copyBtn.onclick = function () {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(BRAVE_FLAG_URL).then(function () {
                    copyBtn.textContent = 'Copied!';
                    setTimeout(function () { if (copyBtn.isConnected) copyBtn.textContent = 'Copy URL'; }, 1500);
                }).catch(function () { toast(BRAVE_FLAG_URL); });
            } else {
                toast(BRAVE_FLAG_URL);
            }
        };

        body.querySelector('#tv-lfs-link').onclick = linkFolder;
        var syncBtn = body.querySelector('#tv-lfs-sync');
        if (syncBtn) syncBtn.onclick = async function () {
            await syncNow({ interactive: true, force: true });
            startWatch();
            renderPanelBody();
        };
        var unlinkBtn = body.querySelector('#tv-lfs-unlink');
        if (unlinkBtn) unlinkBtn.onclick = unlinkFolder;
        body.querySelector('#tv-lfs-watch').onchange = function (e) {
            var p = readPrefs(); p.autoWatch = e.target.checked; savePrefs(p);
            if (p.autoWatch) startWatch(); else stopWatch();
        };
        body.querySelector('#tv-lfs-reload').onchange = function (e) {
            var p = readPrefs(); p.autoReload = e.target.checked; savePrefs(p);
        };
    }

    function escapeHtml(s) {
        return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function openPanel() {
        if (_modalEl && _modalEl.isConnected) { renderPanelBody(); return; }
        var overlay = document.createElement('div');
        overlay.id = 'tv-lfs-modal';
        overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483630;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:16px;';
        overlay.innerHTML = ''
            + '<div style="width:100%;max-width:460px;background:#fff;border-radius:12px;box-shadow:0 20px 50px rgba(0,0,0,.28);overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;">'
            +   '<div style="display:flex;justify-content:space-between;align-items:center;padding:14px 16px;border-bottom:1px solid #e2e8f0;">'
            +     '<div style="font-weight:700;font-size:14.5px;color:#0f172a;">Local Folder Sync</div>'
            +     '<button id="tv-lfs-close" type="button" style="border:none;background:transparent;font-size:20px;color:#64748b;cursor:pointer;line-height:1;">×</button>'
            +   '</div>'
            +   '<div id="tv-lfs-body" style="padding:14px 16px;"></div>'
            + '</div>';
        overlay.onclick = function (e) { if (e.target === overlay) overlay.remove(); };
        overlay.querySelector('#tv-lfs-close').onclick = function () { overlay.remove(); };
        document.body.appendChild(overlay);
        _modalEl = overlay;
        renderPanelBody();
    }

    async function init() {
        var handle = await getHandle();
        if (!handle) {
            try { localStorage.removeItem('tv_local_folder_linked'); } catch (_) {}
            updateToolbarDot('none');
            return;
        }
        try { if (localStorage.getItem('tv_local_folder_linked') !== '1') localStorage.setItem('tv_local_folder_linked', '1'); } catch (_) {}
        var perm = await handle.queryPermission({ mode: 'read' });
        updateToolbarDot(perm === 'granted' ? 'granted' : 'prompt');
        if (perm === 'granted' && readPrefs().autoWatch) {
            await syncNow({ interactive: false, force: false });
            startWatch();
        }
    }

    root.TVLocalFolderSync = {
        openPanel: openPanel,
        linkFolder: linkFolder,
        syncNow: syncNow,
        unlinkFolder: unlinkFolder,
        init: init
    };
    init();
})(typeof window !== 'undefined' ? window : globalThis);
