/**
 * Post-Wave-2 IndexedDB SHA Cache Maintenance (LRU pruning & offline snap refresh).
 */
(function () {
  'use strict';
  const DB = 'tv_asset_cache_v1';
  const ST = 'scripts';
  const MAX_ENTRIES = 90;

  async function maintainShaCache() {
    const base = String(window.TV_APP_BASE || '');
    if (!base || typeof indexedDB === 'undefined') return;
    let manifest = null;
    try {
      const snap = JSON.parse(localStorage.getItem('tv_asset_manifest_snap_v1::' + base) || 'null');
      if (snap && snap.schema === 'tv_asset_manifest_v1') manifest = snap;
    } catch (_) {}

    // Only refresh manifest in background when boot fell back to offline snapshot
    if (window.__tvAssetCacheStats && window.__tvAssetCacheStats.enabled && window.__tvAssetCacheStats.fromSnap) {
      try {
        const res = await fetch(`${base}asset_manifest.json?_=${Date.now()}`, { cache: 'no-store' });
        if (res && res.ok) {
          const j = await res.json();
          if (j && j.schema === 'tv_asset_manifest_v1' && j.files) {
            manifest = j;
            localStorage.setItem('tv_asset_manifest_snap_v1::' + base, JSON.stringify(j));
            if (j.short_sha) {
              const sv = String(j.short_sha).slice(0, 12);
              if (typeof window !== 'undefined' && window.TV_APP_PREVIEW_SCOPE === 'tab') {
                sessionStorage.setItem('tv_app_ver_tab', sv);
              } else {
                localStorage.setItem('tv_app_ver', sv);
              }
            }
          }
        }
      } catch (_) {}
    }

    if (!manifest || !manifest.files) return;
    try {
      const db = await new Promise((resolve) => {
        const r = indexedDB.open(DB, 1);
        r.onsuccess = () => resolve(r.result || null);
        r.onerror = r.onblocked = () => resolve(null);
      });
      if (!db || !db.objectStoreNames.contains(ST)) return;
      const rows = await new Promise((resolve) => {
        const tx = db.transaction(ST, 'readonly');
        const req = tx.objectStore(ST).getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve([]);
      });
      if (rows.length <= MAX_ENTRIES) return;
      const keep = new Set(Object.keys(manifest.files).map((p) => `${p}@${manifest.files[p]}`));
      const stale = rows.filter((r) => r && r.key && !keep.has(r.key)).sort((a, b) => (a.at || 0) - (b.at || 0));
      const delCount = Math.min(rows.length - MAX_ENTRIES, stale.length);
      if (delCount > 0) {
        const tx = db.transaction(ST, 'readwrite');
        const store = tx.objectStore(ST);
        for (let i = 0; i < delCount; i++) store.delete(stale[i].key);
      }
    } catch (_) {}
  }

  window.__tvClearAssetCache = async () => {
    try { localStorage.removeItem('tv_asset_manifest_snap_v1::' + (window.TV_APP_BASE || '')); } catch (_) {}
    return new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(false);
      const r = indexedDB.deleteDatabase(DB);
      r.onsuccess = () => resolve(true);
      r.onerror = r.onblocked = () => resolve(false);
    });
  };

  setTimeout(() => { maintainShaCache(); }, 2500);
})();
