const DB_NAME = 'TradingViewCacheDB';
const DB_VERSION = 8;

const SyncManager = {
    db: null,

    init() {
        return new Promise((resolve, reject) => {
            if (this.db) return resolve(this.db);
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = (e) => {
                const db = e.target.result;
                // Wipe all stores on any version upgrade to ensure clean state
                if (db.objectStoreNames.contains('expiries')) {
                    db.deleteObjectStore('expiries');
                }
                if (db.objectStoreNames.contains('parquetFiles')) {
                    db.deleteObjectStore('parquetFiles');
                }
                if (db.objectStoreNames.contains('csvExpiries')) {
                    db.deleteObjectStore('csvExpiries');
                }
                db.createObjectStore('expiries', { keyPath: 'id' });
                db.createObjectStore('parquetFiles', { keyPath: 'url' });
                db.createObjectStore('csvExpiries', { keyPath: 'baseTicker' });
            };
            req.onsuccess = (e) => {
                this.db = e.target.result;
                resolve(this.db);
            };
            req.onerror = () => reject(req.error);
        });
    },

    async getCsvExpiries(baseTicker) {
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction('csvExpiries', 'readonly');
            const req = tx.objectStore('csvExpiries').get(baseTicker);
            req.onsuccess = () => resolve(req.result ? req.result.data : null);
            req.onerror = () => reject(req.error);
        });
    },
    
    async getAllCsvExpiries() {
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction('csvExpiries', 'readonly');
            const req = tx.objectStore('csvExpiries').getAll();
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => reject(req.error);
        });
    },

    async saveCsvExpiries(baseTicker, data) {
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction('csvExpiries', 'readwrite');
            const store = tx.objectStore('csvExpiries');
            const req = store.put({ baseTicker, data, lastUpdated: Date.now() });
            req.onsuccess = () => resolve();
            req.onerror = () => reject(req.error);
        });
    },
    
    async syncCsvExpiries(baseTickers, force = false) {
        const now = Date.now(), csvTtl = 6 * 3600 * 1000;
        const cached = !force ? await this.getAllCsvExpiries().catch(() => []) : [];
        const freshSet = new Set(cached.filter((r) => r && (now - Number(r.lastUpdated || 0)) < csvTtl).map((r) => r.baseTicker));
        for (const bt of baseTickers) {
            if (!force && freshSet.has(bt)) continue;
            try {
                const url = `https://huggingface.co/datasets/deep776/FYERS_${bt}/resolve/main/${bt}/${bt}_expiries.csv`;
                const res = await fetch(url, typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? { signal: AbortSignal.timeout(8000) } : undefined);
                if (!res.ok) continue;
                const text = await res.text();
                const lines = text.trim().split('\n').slice(1);
                const expiryByDateStr = new Map();
                for (const line of lines) {
                    const parts = line.split(',');
                    if (parts.length < 2) continue;
                    const dateStrRaw = parts[0];
                    const ts = parts[1];
                    if (!dateStrRaw || !ts) continue;
                    const dParts = dateStrRaw.split('-');
                    if (dParts.length === 3) {
                        const yyyymmdd = `${dParts[2]}${dParts[1]}${dParts[0]}`;
                        const dateObjValue = parseInt(ts) * 1000;
                        const mStr = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][parseInt(dParts[1])-1];
                        const year = parseInt(dParts[2], 10);
                        let monthLabel = mStr;
                        const currentYear = new Date().getFullYear();
                        if (year !== currentYear && year > 2000) {
                            monthLabel += " '" + (year % 100).toString().padStart(2, '0');
                        }
                        const item = {
                            id: `dummy_${bt}_${yyyymmdd}`,
                            baseTicker: bt,
                            dateStr: yyyymmdd,
                            dateObjValue: dateObjValue,
                            day: dParts[0],
                            monthLabel: monthLabel,
                            isDummy: true,
                            expiryType: parts[3] ? parts[3].trim() : '',
                            expiryCode: parts[4] ? parts[4].trim() : ''
                        };
                        const existing = expiryByDateStr.get(yyyymmdd);
                        if (!existing || item.dateObjValue > existing.dateObjValue) {
                            expiryByDateStr.set(yyyymmdd, item);
                        }
                    }
                }
                const csvExpiries = Array.from(expiryByDateStr.values());
                csvExpiries.sort((a,b) => a.dateObjValue - b.dateObjValue);
                await this.saveCsvExpiries(bt, csvExpiries);
                window.dispatchEvent(new CustomEvent('hf_csv_updated', { detail: bt }));
            } catch(e) {}
        }
    },

    
    async getParquetFile(url) {
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction('parquetFiles', 'readwrite');
            const store = tx.objectStore('parquetFiles');
            const req = store.get(url);
            req.onsuccess = () => {
                if (req.result) {
                    req.result.lastAccessed = Date.now();
                    store.put(req.result);
                    resolve(req.result.buffer);
                } else {
                    resolve(null);
                }
            };
            req.onerror = () => reject(req.error);
        });
    },

    async saveParquetFile(url, buffer) {
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction('parquetFiles', 'readwrite');
            const store = tx.objectStore('parquetFiles');
            const req = store.put({ url: url, buffer: buffer, lastAccessed: Date.now() });
            req.onsuccess = () => resolve();
            req.onerror = () => reject(req.error);
        });
    },

    async garbageCollectCache() {
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction('parquetFiles', 'readwrite');
            const store = tx.objectStore('parquetFiles');
            const req = store.openCursor();
            
            const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
            const now = Date.now();
            let deletedCount = 0;

            let comboOpenedMap = {};
            try {
                comboOpenedMap = JSON.parse(localStorage.getItem('mt5_combo_last_opened') || '{}');
            } catch (_) {}
            
            req.onsuccess = (e) => {
                const cursor = e.target.result;
                if (cursor) {
                    const url = cursor.value.url || '';
                    const lastAccessed = cursor.value.lastAccessed || 0; 
                    let isExpired = (now - lastAccessed > SEVEN_DAYS_MS);

                    // Cross-check Server + Ticker combo activity
                    if (!isExpired && url.includes('MT5_')) {
                        const match = url.match(/MT5_([A-Za-z0-9_-]+)_([A-Za-z0-9_-]+)/);
                        if (match) {
                            const comboKey = `${match[1]}_${match[2]}`;
                            const comboLast = comboOpenedMap[comboKey];
                            if (comboLast && (now - comboLast > SEVEN_DAYS_MS)) {
                                isExpired = true;
                            }
                        }
                    }

                    if (isExpired) {
                        cursor.delete();
                        deletedCount++;
                    }
                    cursor.continue();
                } else {
                    if (deletedCount > 0) {
                        console.log(`[SyncManager] Garbage collected ${deletedCount} unused Parquet files older than 1 week (7 days).`);
                    }
                    resolve(deletedCount);
                }
            };
            req.onerror = () => reject(req.error);
        });
    },

    async getParquetStorageStats() {
        await this.init();
        return new Promise((resolve) => {
            const tx = this.db.transaction('parquetFiles', 'readonly');
            const store = tx.objectStore('parquetFiles');
            const req = store.openCursor();
            
            const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
            const now = Date.now();
            let totalBytes = 0;
            let fileCount = 0;
            let expiredCount = 0;
            let expiredBytes = 0;

            let comboOpenedMap = {};
            try {
                comboOpenedMap = JSON.parse(localStorage.getItem('mt5_combo_last_opened') || '{}');
            } catch (_) {}

            req.onsuccess = (e) => {
                const cursor = e.target.result;
                if (cursor) {
                    fileCount++;
                    const buf = cursor.value.buffer;
                    const byteLen = buf ? (buf.byteLength || buf.length || 0) : 0;
                    totalBytes += byteLen;
                    const lastAcc = cursor.value.lastAccessed || 0;
                    let isExpired = (now - lastAcc > SEVEN_DAYS_MS);

                    // Cross-check Server + Ticker combo activity
                    if (!isExpired && cursor.value.url && cursor.value.url.includes('MT5_')) {
                        const match = cursor.value.url.match(/MT5_([A-Za-z0-9_-]+)_([A-Za-z0-9_-]+)/);
                        if (match) {
                            const comboKey = `${match[1]}_${match[2]}`;
                            const comboLast = comboOpenedMap[comboKey];
                            if (comboLast && (now - comboLast > SEVEN_DAYS_MS)) {
                                isExpired = true;
                            }
                        }
                    }

                    if (isExpired) {
                        expiredCount++;
                        expiredBytes += byteLen;
                    }
                    cursor.continue();
                } else {
                    resolve({
                        totalBytes,
                        totalMb: (totalBytes / (1024 * 1024)).toFixed(2),
                        fileCount,
                        expiredCount,
                        expiredMb: (expiredBytes / (1024 * 1024)).toFixed(2)
                    });
                }
            };
            req.onerror = () => resolve({ totalBytes: 0, totalMb: '0.00', fileCount: 0, expiredCount: 0, expiredMb: '0.00' });
        });
    },

    async clearExpiredParquetFiles() {
        return this.garbageCollectCache();
    },

    async clearAllParquetFiles() {
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction('parquetFiles', 'readwrite');
            const store = tx.objectStore('parquetFiles');
            const req = store.clear();
            req.onsuccess = () => {
                console.log("[SyncManager] Successfully purged all cached Parquet files.");
                resolve();
            };
            req.onerror = () => reject(req.error);
        });
    },

    async getAllExpiries() {
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction('expiries', 'readonly');
            const store = tx.objectStore('expiries');
            const req = store.getAll();
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => reject(req.error);
        });
    },

    async saveExpiry(expiryData) {
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction('expiries', 'readwrite');
            const store = tx.objectStore('expiries');
            const req = store.put(expiryData); // put will insert or overwrite based on dateStr key
            req.onsuccess = () => {
                window.dispatchEvent(new CustomEvent('hf_expiry_updated', { detail: expiryData.id }));
                resolve();
            };
            req.onerror = () => reject(req.error);
        });
    },

    async ensureFilesLoaded(expiry) {
        if (expiry.files && expiry.files.length > 0) return expiry.files;
        if (expiry.isDummy) return [];
        try {
            const url = `https://huggingface.co/api/datasets/deep776/FYERS_${expiry.baseTicker}/tree/main/${expiry.baseTicker}/option_data/parquet/${expiry.folderPath}`;
            let currentUrl = url;
            let allFiles = [];
            while(currentUrl) {
                const res = await fetch(currentUrl);
                if(!res.ok) break;
                const chunk = await res.json();
                allFiles = allFiles.concat(chunk);
                const linkHeader = res.headers.get('link');
                if (linkHeader && linkHeader.includes('rel="next"')) {
                    const match = linkHeader.match(/<([^>]+)>;\s*rel="next"/);
                    currentUrl = match ? match[1] : null;
                } else currentUrl = null;
            }
            expiry.files = allFiles;
            try { await this.saveExpiry(expiry); } catch(e){}
            return allFiles;
        } catch(e) {
            console.error("Failed to lazy load files for", expiry.id, e);
            return [];
        }
    },
    
    async forceSyncExpiry(id) {
        const remote = this.latestFolders && this.latestFolders[id];
        if (!remote) return false;
        
        const local = await this.getExpiry(id);
        if (!local || remote.timeStr > local.timeStr) {
            console.log(`[SyncManager] Force syncing clicked expiry: ${id}`);
            await this._fetchAndSaveExpiry(id, remote);
            return true;
        }
        return false;
    },
    
    async getExpiry(id) {
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction('expiries', 'readonly');
            const req = tx.objectStore('expiries').get(id);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    },
    
    async _fetchAndSaveExpiry(id, remote) {
        try {
            const files = []; // We now resolve files on-demand in datafeed.js
            
            const year = parseInt(remote.dateStr.slice(0,4), 10);
            const monthNum = parseInt(remote.dateStr.slice(4,6), 10);
            const day = parseInt(remote.dateStr.slice(6,8), 10);
            
            const dateObj = new Date(year, monthNum - 1, day);
            const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
            let monthLabel = monthNames[dateObj.getMonth()] || "Unk";
            
            const currentYear = new Date().getFullYear();
            if (year !== currentYear && year > 2000) {
                monthLabel += " '" + (year % 100).toString().padStart(2, '0');
            }
            
            let expiryCode = remote.expiryCode;
            let expiryType = remote.expiryType;
            if (!expiryCode) {
                try {
                    const csvList = await this.getCsvExpiries(remote.baseTicker);
                    const ce = csvList ? csvList.find(c => c.dateStr === remote.dateStr) : null;
                    if (ce) {
                        expiryCode = ce.expiryCode;
                        expiryType = ce.expiryType;
                    }
                } catch(e) {}
            }
            if (!expiryCode && remote.dateStr && remote.dateStr.length === 8) {
                const m = parseInt(remote.dateStr.slice(4, 6), 10);
                const d = remote.dateStr.slice(6, 8);
                const weeklyMonthChars = ['', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'O', 'N', 'D'];
                const monthNames = ['', 'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
                expiryCode = (expiryType === 'M') ? (monthNames[m] || '') : `${weeklyMonthChars[m]}${d}`;
            }

            const expiryData = {
                id: id,
                baseTicker: remote.baseTicker,
                dateStr: remote.dateStr,
                timeStr: remote.timeStr,
                folderPath: remote.folderPath,
                trackerData: remote.trackerData,
                files: files,
                dateObjValue: dateObj.getTime(),
                monthLabel: monthLabel,
                day: day,
                year: year,
                expiryCode: expiryCode || '',
                expiryType: expiryType || ''
            };
            
            await this.saveExpiry(expiryData);
            return expiryData;
        } catch(e) {
            console.error(`Failed to fetch files for ${id}`, e);
        }
    },

    async syncRoot(force = false) {
        const SYNC_TTL_MS = 30 * 60 * 1000, SYNC_KEY = 'tv_hf_root_sync_ts_v1';
        if (this._isRootSyncing) return;
        if (!force && typeof localStorage !== 'undefined') {
            try {
                const last = Number(localStorage.getItem(SYNC_KEY) || 0);
                if (last > 0 && (Date.now() - last) < SYNC_TTL_MS) return;
            } catch (_) {}
        }
        this._isRootSyncing = true;
        try {
            console.debug("[SyncManager] Fetching root HF datasets...");
            const res = await fetch("https://huggingface.co/api/datasets?author=deep776", {
                signal: AbortSignal.timeout(12000)
            });
            if (!res.ok) throw new Error("Fetch failed");
            const datasets = await res.json();
            
            this.latestFolders = {};
            const baseTickers = [];
            
            for (let item of datasets) {
                const id = item.id;
                if (id && (id.startsWith('deep776/FYERS_NSE_') || id.startsWith('deep776/FYERS_BSE_') || id.startsWith('deep776/FYERS_MCX_'))) {
                    const baseTicker = id.replace('deep776/FYERS_', '');
                    baseTickers.push(baseTicker);
                }
            }
            
            // Kick off CSV sync in background (6h TTL per ticker)
            this.syncCsvExpiries(baseTickers, force).catch(e => console.error("CSV sync failed", e));
            
            // Query trackers across all HF datasets (including MCX commodities, which provide _tracker.csv)
            const trackerTickers = baseTickers;
            await Promise.all(trackerTickers.map(async (baseTicker) => {
                try {
                    const trackerUrl = `https://huggingface.co/datasets/deep776/FYERS_${baseTicker}/resolve/main/${baseTicker}/${baseTicker}_tracker.csv`;
                    const trRes = await fetch(trackerUrl, typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? { signal: AbortSignal.timeout(8000) } : undefined);
                    if (!trRes.ok) return;
                    const text = await trRes.text();
                    
                    const allLines = text.trim().split('\n');
                    if (allLines.length < 2) return;
                    const header = allLines[0].split(',').map(h => h.trim());
                    const lines = allLines.slice(1);
                    
                    const getCol = (parts, name) => {
                        const idx = header.indexOf(name);
                        return idx !== -1 ? parts[idx] : null;
                    };
                    
                    for (const line of lines) {
                        const parts = line.split(',');
                        if (parts.length < 9) continue;
                        
                        const run_name = getCol(parts, 'run_name') || parts[0];
                        // Extract dateStr and timeStr from run_name e.g. NSE_NIFTY50_INDEX_20261006_131747
                        const match = run_name.match(/_(\d{8})_(\d{6})$/);
                        if (match) {
                            const dateStr = match[1];
                            const timeStr = match[2];
                            const id = `${baseTicker}_${dateStr}`;
                            
                            const trackerData = {
                                run_name: run_name,
                                ticker: getCol(parts, 'ticker') || parts[1],
                                symbol: getCol(parts, 'symbol') || parts[2],
                                rounding_multiple: parseInt(getCol(parts, 'rounding_multiple') || parts[3], 10),
                                index_available: (getCol(parts, 'index_available') || parts[4]) === 'True',
                                futures_available: (getCol(parts, 'futures_available') || parts[5]) === 'True',
                                lowest_strike: parseInt(getCol(parts, 'lowest_strike') || parts[6], 10),
                                highest_strike: parseInt(getCol(parts, 'highest_strike') || parts[7], 10),
                                timeframes: getCol(parts, 'timeframes') || parts[8]
                            };
                            
                            const startDate = getCol(parts, 'start_date');
                            if (startDate) trackerData.start_date = startDate;
                            
                            const endDate = getCol(parts, 'end_date');
                            if (endDate) trackerData.end_date = endDate;
                            
                            if (!this.latestFolders[id] || timeStr > this.latestFolders[id].timeStr) {
                                this.latestFolders[id] = {
                                    id, baseTicker, dateStr, timeStr, folderPath: run_name, trackerData
                                };
                            }
                        }
                    }
                } catch (e) {
                    console.error("Failed to fetch tracker for", baseTicker, e);
                }
            }));

            const cachedExpiries = await this.getAllExpiries();
            const cacheMap = {};
            cachedExpiries.forEach(e => cacheMap[e.id] = e);

            const outdated = [];
            for (const id in this.latestFolders) {
                const remote = this.latestFolders[id];
                const local = cacheMap[id];
                if (!local || remote.timeStr > local.timeStr) {
                    outdated.push({id, remote});
                }
            }
            
            if (typeof localStorage !== 'undefined') {
                try { localStorage.setItem(SYNC_KEY, String(Date.now())); } catch (_) {}
            }
            if (outdated.length > 0) {
                console.log(`[SyncManager] Found ${outdated.length} outdated folders. Starting prioritized sync...`);
                
                // Determine the active symbol to prioritize
                let activeBase = window.ACTIVE_BASE_TICKER;
                if (!activeBase) {
                    try {
                        // Check URL params for the requested symbol
                        const urlParams = new URLSearchParams(window.location.search);
                        let chartSym = urlParams.get('symbol') || 'NIFTY50-INDEX';
                        try { if (window.tvWidget) chartSym = window.tvWidget.activeChart().symbol(); } catch(e) {}
                        const possible = [...new Set(outdated.map(o => o.remote.baseTicker))];
                        if (window.getBaseTickerFromSymbol) {
                            activeBase = window.getBaseTickerFromSymbol(chartSym, possible);
                        } else {
                            let sym = chartSym.replace(/^[A-Z]+:/, '').toUpperCase();
                            if (sym.startsWith('CRUDEOILM')) activeBase = possible.find(p => p.includes('CRUDEOILM'));
                            else if (sym.startsWith('CRUDEOIL')) activeBase = possible.find(p => p.includes('CRUDEOIL') && !p.includes('CRUDEOILM'));
                            else if (sym.startsWith('NATGASMINI')) activeBase = possible.find(p => p.includes('NATGASMINI'));
                            else if (sym.startsWith('NATURALGAS')) activeBase = possible.find(p => p.includes('NATURALGAS'));
                            else if (sym.startsWith('GOLDM')) activeBase = possible.find(p => p.includes('GOLDM'));
                            else if (sym.startsWith('GOLD')) activeBase = possible.find(p => p.includes('GOLD') && !p.includes('GOLDM'));
                            else if (sym.startsWith('SILVERM')) activeBase = possible.find(p => p.includes('SILVERM'));
                            else if (sym.startsWith('SILVER')) activeBase = possible.find(p => p.includes('SILVER') && !p.includes('SILVERM'));
                            else if (sym.startsWith('COPPER')) activeBase = possible.find(p => p.includes('COPPER'));
                            else if (sym.startsWith('ZINC')) activeBase = possible.find(p => p.includes('ZINC'));
                            else if (sym.startsWith('FINNIFTY')) activeBase = possible.find(p => p.includes('FINNIFTY'));
                            else if (sym.startsWith('BANKNIFTY') || sym.startsWith('NIFTYBANK')) activeBase = possible.find(p => p.includes('NIFTYBANK') || p.includes('BANKNIFTY'));
                            else if (sym.startsWith('SENSEX')) activeBase = possible.find(p => p.includes('SENSEX'));
                            else if (sym.startsWith('BANKEX')) activeBase = possible.find(p => p.includes('BANKEX'));
                            else activeBase = possible.find(p => p.includes('NIFTY50') || p.includes('_NIFTY_'));
                            if (!activeBase) activeBase = possible[0];
                        }
                    } catch(e) {}
                }
                
                // Split into active (must load now) vs background (load later)
                const activeEntries = outdated.filter(o => o.remote.baseTicker === activeBase);
                const backgroundEntries = outdated.filter(o => o.remote.baseTicker !== activeBase);
                
                // Phase 1: Synchronously download the active symbol's file lists (blocks syncRoot resolution)
                if (activeEntries.length > 0) {
                    console.log(`[SyncManager] Phase 1: Downloading ${activeEntries.length} entries for active symbol ${activeBase}...`);
                    // Sort by newest first within the active symbol
                    activeEntries.sort((a, b) => b.remote.dateStr.localeCompare(a.remote.dateStr));
                    for (const task of activeEntries) {
                        await this._fetchAndSaveExpiry(task.id, task.remote);
                    }
                    console.log(`[SyncManager] Phase 1 complete — chart data is ready!`);
                }
                
                // Phase 2: Download remaining symbols in the background (fire-and-forget)
                if (backgroundEntries.length > 0) {
                    backgroundEntries.sort((a, b) => b.remote.dateStr.localeCompare(a.remote.dateStr));
                    this._processQueue(backgroundEntries);
                }
            } else {
                console.log("[SyncManager] Cache is completely up to date!");
            }
            
            // Fire background garbage collection 10 seconds after sync finishes so it doesn't block the UI
            setTimeout(() => {
                this.garbageCollectCache().catch(e => console.debug("GC failed", e));
            }, 10000);
            
        } catch (e) {
            console.warn("[SyncManager] Root sync failed (offline/network)", e.message || e);
        } finally {
            this._isRootSyncing = false;
        }
    },
    
    async _processQueue(outdatedQueue) {
        if (this._isProcessingQueue) return;
        this._isProcessingQueue = true;
        
        for (let task of outdatedQueue) {
            const local = await this.getExpiry(task.id);
            if (!local || task.remote.timeStr > local.timeStr) {
                await this._fetchAndSaveExpiry(task.id, task.remote);
                await new Promise(r => setTimeout(r, 500));
            }
        }
        
        this._isProcessingQueue = false;
        console.log("[SyncManager] Background slow sync complete.");
    }
};

window.SyncManager = SyncManager;
window.TVSyncManager = SyncManager;
try { window.dispatchEvent(new CustomEvent('tv_sync_manager_ready')); } catch (_) {}

// Open local IndexedDB immediately (<10ms); defer HuggingFace syncRoot() until after tv:chartReady
// (or on-demand cache miss in datafeed.js) so HF traffic never contends with initial chart load.
SyncManager._idbPromise = SyncManager.init().catch((e) => { console.warn('[SyncManager] IDB init note:', e); });
SyncManager._kickSyncRootOnce = function () {
    if (!this._syncStartedPromise) {
        this._syncStartedPromise = this._idbPromise.then(() => this.syncRoot());
        this._syncPromise = this._syncStartedPromise;
    }
    return this._syncStartedPromise;
};
SyncManager._syncPromise = null;
(function schedulePostChartSync() {
    let fired = false;
    const go = () => {
        if (fired) return;
        fired = true;
        SyncManager._kickSyncRootOnce();
    };
    if (typeof window !== 'undefined' && window.__tvChartReady) {
        setTimeout(go, 0);
    } else if (typeof window !== 'undefined') {
        window.addEventListener('tv:chartReady', () => setTimeout(go, 120), { once: true });
        setTimeout(go, 25000);
    } else {
        setTimeout(go, 0);
    }
})();

// Check every 30 minutes only while visible (zero 60s HF 307/304 poll storm)
setInterval(() => {
    if (typeof document === 'undefined' || !document.hidden) SyncManager.syncRoot(false);
}, 30 * 60 * 1000);

// Schedule 7-day LRU garbage collection (startup + hourly)
setTimeout(() => {
    SyncManager.garbageCollectCache().catch(e => console.debug("Startup Parquet GC note:", e));
}, 5000);
setInterval(() => {
    SyncManager.garbageCollectCache().catch(e => console.debug("Hourly Parquet GC note:", e));
}, 3600000);

window.addEventListener('hf_csv_updated', () => {
    if (window.FyersAPI) window.FyersAPI.clearCache();
});
window.addEventListener('hf_expiry_updated', () => {
    if (window.FyersAPI) window.FyersAPI.clearCache();
});
