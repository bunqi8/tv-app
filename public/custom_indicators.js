// --- GLOBAL SMART DRAWING POOL (ZERO-FLICKER DIFFING & FALLBACK ENGINE) ---
(function(){
function pEps(a,b,o){if(o&&Number(o.priceEps)>0)return Number(o.priceEps);var r=Math.max(Math.abs(a||0),Math.abs(b||0));return r>0?Math.max(1e-9,r*1e-9):1e-9;}
function ptsEq(A,B,o){if(!A||!B||A.length!==B.length)return false;for(var i=0;i<A.length;i++){var a=A[i],b=B[i];if(!a||!b||a.time!==b.time||Math.abs((a.price||0)-(b.price||0))>pEps(a.price,b.price,o))return false;}return true;}
function ptEq(a,b,o){return !!(a&&b&&a.time===b.time&&Math.abs((a.price||0)-(b.price||0))<=pEps(a.price,b.price,o));}
function ovEq(A,B){if(A===B)return true;var a=A&&typeof A==="object"?A:null,b=B&&typeof B==="object"?B:null;if(!a&&!b)return true;var ka=a?Object.keys(a):[],kb=b?Object.keys(b):[];if(ka.length!==kb.length)return false;for(var i=0;i<ka.length;i++)if(!Object.prototype.hasOwnProperty.call(b,ka[i])||a[ka[i]]!==b[ka[i]])return false;return true;}
function changed(ex,ds){if(ex.type!==ds.type)return true;var eo=ex.options||{},no=ds.options||{};if(eo.shape!==no.shape||eo.text!==no.text||eo.ownerStudyId!==no.ownerStudyId||!ovEq(eo.overrides,no.overrides))return true;return ds.type==="multipoint"?!ptsEq(ex.points,ds.points,no):!ptEq(ex.point,ds.point,no);}
function rmEnt(ch,id){if(!ch||!id||typeof ch.removeEntity!=="function")return;try{if(ch._chartWidget&&typeof ch._chartWidget.model==="function"){var m=ch._chartWidget.model(),im=m&&typeof m.model==="function"?m.model():m;if(im&&typeof im.dataSourceForId==="function"&&!im.dataSourceForId(id))return;}ch.removeEntity(id,{disableUndo:true});}catch(_){}}
function SmartDrawingPool(){this.activeShapes=new Map();this._gen=0;this._chart=null;}
SmartDrawingPool.prototype.sync=function(listIn,ch,studyId){
if(!ch||typeof ch.createShape!=="function")return;
if(this._chart&&this._chart!==ch)this.clearAll(this._chart);
this._chart=ch;var gen=++this._gen,next=new Map(),keys=new Set(),mk=[],list=Array.isArray(listIn)?listIn:[];
for(var i=0;i<list.length;i++){
var it=list[i];if(!it||!it.key)continue;
var o=it.options||{};if(studyId&&!o.ownerStudyId)o=Object.assign({},o,{ownerStudyId:studyId});
var n=o===it.options?it:Object.assign({},it,{options:o});keys.add(n.key);
var ex=this.activeShapes.get(n.key);
if(ex&&!ex.isDestroyed){if(!changed(ex,n)){next.set(n.key,ex);continue;}ex.isDestroyed=true;if(ex.id)rmEnt(ch,ex.id);}
mk.push(n);
}
for(var e of this.activeShapes.entries()){var os=e[1];if(!keys.has(e[0])&&os&&!os.isDestroyed){os.isDestroyed=true;if(os.id)rmEnt(ch,os.id);}}
var self=this;
for(var j=0;j<mk.length;j++){
var ni=mk[j],ro=ni.options&&ni.options.overrides?Object.assign({},ni.options,{overrides:Object.assign({},ni.options.overrides)}):(ni.options?Object.assign({},ni.options):{});
var rec={key:ni.key,type:ni.type,points:ni.points?ni.points.map(function(p){return{time:p.time,price:p.price};}):null,point:ni.point?{time:ni.point.time,price:ni.point.price}:null,options:ro,text:ro.text||"",id:null,isText:!!ni.isText,isDestroyed:false,gen:gen};
next.set(ni.key,rec);
(function(r,it){try{var pr=(it.type==="multipoint"&&typeof ch.createMultipointShape==="function")?ch.createMultipointShape(it.points,it.options):ch.createShape(it.point,it.options);if(pr&&typeof pr.then==="function"){pr.then(function(id){if(!id)return;if(r.isDestroyed||self._chart!==ch){rmEnt(ch,id);return;}r.id=id;}).catch(function(){});}else if(typeof pr==="string")r.id=pr;}catch(_){}})(rec,ni);
}
this.activeShapes=next;
};
SmartDrawingPool.prototype.clearAll=function(ch){this._gen++;var t=ch||this._chart;for(var e of this.activeShapes.entries()){var r=e[1];if(r){r.isDestroyed=true;if(r.id&&t)rmEnt(t,r.id);}}this.activeShapes.clear();if(!ch||ch===this._chart)this._chart=null;};
window.SmartDrawingPool=SmartDrawingPool;
})();

window.isStrategyScript=function(c){if(!c||typeof c!=='string')return false;const b=/this\.strategy\.buy|strategy\.buy|action\s*:\s*['"]BUY['"]/i.test(c),s=/this\.strategy\.sell|strategy\.sell|action\s*:\s*['"]SELL['"]/i.test(c),x=/action\s*:\s*['"](?:CLOSE|EXIT)['"]|this\.strategy\.(?:close|exit)/i.test(c);return(b&&s)||((b||s)&&x);};

// Sanitizes indicator/strategy titles by removing creator tags like [LuxAlgo], [LazyBear], (by ChartArt), etc.
window.sanitizeIndicatorName = function(name) {
    if (!name || typeof name !== 'string') return name;
    let clean = name;
    if (clean === 'CM_Ultimate_MA_MTF_V2' || clean === 'CM Ultimate MA MTF V2' || clean === 'UltimateMA') {
        return 'MA Ultimate MTF v2';
    }
    clean = clean.replace(/\s*\[\s*(?:LuxAlgo|LazyBear|ChartArt)[^\]]*\]/gi, '');
    clean = clean.replace(/\s*\(\s*by\s+[^)]+\)/gi, '');
    clean = clean.replace(/\s*\[\s*by\s+[^\]]+\]/gi, '');
    clean = clean.replace(/\s+by\s+(?:LuxAlgo|LazyBear|ChartArt)\b/gi, '');
    clean = clean.replace(/\s{2,}/g, ' ').trim();
    return clean;
};

window.__tvStorageBoot=window.__tvStorageBoot||(()=>{const p={backup:null,archives:[],mt5Symbols:{},deletedMt5Ids:[]},q=e=>e&&(e.name==="QuotaExceededError"||e.name==="NS_ERROR_DOM_QUOTA_REACHED"||e.code===22||e.code===1014||/quota/i.test(String(e.message||e))),po=r=>{try{const x=JSON.parse(r||"");return x&&typeof x==="object"&&!Array.isArray(x)?x:null;}catch(_){return null;}},rc=ls=>{let pri=po(ls.getItem("tv_local_indicators")),bak=po(ls.getItem("tv_local_indicators_backup"));if((!pri||!Object.keys(pri).length)&&bak&&Object.keys(bak).length){try{ls.removeItem("tv_local_indicators_archive");ls.setItem("tv_local_indicators",JSON.stringify(bak));pri=bak;}catch(_){}}try{const ar=JSON.parse(ls.getItem("tv_local_indicators_archive")||"null");if(Array.isArray(ar)&&ar.length)p.archives=ar.concat(p.archives).slice(0,5);ls.removeItem("tv_local_indicators_archive");}catch(_){}if(bak&&pri&&Object.keys(pri).length>=Object.keys(bak).length){p.backup=bak;ls.removeItem("tv_local_indicators_backup");}for(let i=ls.length-1;i>=0;i--){const k=ls.key(i);if(k&&k.startsWith("mt5_symbols_")){try{const a=JSON.parse(ls.getItem(k)||"null");if(Array.isArray(a)&&a.length)p.mt5Symbols[k.slice(12)]=a;}catch(_){}ls.removeItem(k);}}},b={pending:p,setItem(k,r,l){if(window.TVStorageVault)return window.TVStorageVault.safeSetRaw(localStorage,k,r,{pending:p,mt5Cache:window.MT5API?._accountSymbolsCache,label:l});try{localStorage.setItem(k,r);}catch(e){if(!q(e))throw e;rc(localStorage);localStorage.setItem(k,r);}},putIndicatorBackup(o){if(window.TVStorageVault)window.TVStorageVault.putIndicatorBackup(o).catch(()=>{});else p.backup=o;},appendIndicatorArchive(o,r){if(window.TVStorageVault)window.TVStorageVault.appendIndicatorArchive(o,r).catch(()=>{});else{p.archives.unshift({timestamp:Date.now(),reason:r,count:Object.keys(o||{}).length,data:o});if(p.archives.length>5)p.archives=p.archives.slice(0,5);}},getMt5Symbols(id){const a=String(id||"").trim();if(!a)return null;if(Array.isArray(p.mt5Symbols[a])&&p.mt5Symbols[a].length)return p.mt5Symbols[a];try{const s=JSON.parse(localStorage.getItem("mt5_symbols_"+a)||"null");return Array.isArray(s)&&s.length?s:null;}catch(_){return null;}},putMt5Symbols(id,s){const a=String(id||"").trim();if(!a||!Array.isArray(s)||!s.length)return;if(window.TVStorageVault)window.TVStorageVault.putMt5Symbols(a,s,null,localStorage).catch(()=>{});else{p.mt5Symbols[a]=s;try{localStorage.removeItem("mt5_symbols_"+a);}catch(_){}}},deleteMt5Symbols(id){const a=String(id||"").trim();if(!a)return;delete p.mt5Symbols[a];try{localStorage.removeItem("mt5_symbols_"+a);}catch(_){}if(window.TVStorageVault)window.TVStorageVault.deleteMt5Symbols(a,null,localStorage).catch(()=>{});else p.deletedMt5Ids.push(a);}};return b;})();
window.__tvSafeSet=(k,r,l)=>{const b=window.__tvStorageBoot;if(b)return b.setItem(k,r,l);localStorage.setItem(k,r);};

// --- ROBUST LOCAL INDICATOR STORAGE & AUTO-HEALING ENGINE ---
window.TVLocalStore = window.TVLocalStore || {
    PRIMARY_KEY: 'tv_local_indicators',
    BACKUP_KEY: 'tv_local_indicators_backup',
    ARCHIVE_KEY: 'tv_local_indicators_archive',

    _savePrimary: function(obj, label) {
        window.__tvSafeSet(this.PRIMARY_KEY, JSON.stringify(obj), label || 'indicator');
        window.__tvStorageBoot.putIndicatorBackup(obj);
    },

    getIndicators: function() {
        let primary = {};
        let backup = {};
        try {
            primary = JSON.parse(localStorage.getItem(this.PRIMARY_KEY) || '{}');
            if (typeof primary !== 'object' || primary === null || Array.isArray(primary)) primary = {};
        } catch (e) {
            console.warn("[TVLocalStore] Corrupted primary storage, attempting backup recovery:", e);
            primary = {};
        }

        try {
            backup = JSON.parse(localStorage.getItem(this.BACKUP_KEY) || '{}');
            if (typeof backup !== 'object' || backup === null || Array.isArray(backup)) backup = {};
        } catch (e) {
            backup = {};
        }

        let healed = false;
        if (primary['CM_Ultimate_MA_MTF_V2']) {
            primary['MA Ultimate MTF v2'] = { ...primary['CM_Ultimate_MA_MTF_V2'], name: 'MA Ultimate MTF v2' };
            delete primary['CM_Ultimate_MA_MTF_V2'];
            healed = true;
        }
        if (backup['CM_Ultimate_MA_MTF_V2']) {
            backup['MA Ultimate MTF v2'] = { ...backup['CM_Ultimate_MA_MTF_V2'], name: 'MA Ultimate MTF v2' };
            delete backup['CM_Ultimate_MA_MTF_V2'];
            healed = true;
        }

        for (const k in backup) {
            if (!primary[k] && backup[k]) {
                primary[k] = backup[k];
                healed = true;
            }
        }

        if (healed) { try { this._savePrimary(primary, 'indicators'); } catch (_) {} }
        else window.__tvStorageBoot.putIndicatorBackup(Object.keys(primary).length ? primary : backup);

        // Auto-sanitize existing stored indicators: strip creator suffixes ([LuxAlgo], [LazyBear], (by ChartArt), etc.)
        let sanitized = false;
        const cleanedPrimary = {};
        for (const rawKey in primary) {
            const cleanKey = window.sanitizeIndicatorName(rawKey);
            let code = primary[rawKey];
            if (cleanKey !== rawKey) {
                sanitized = true;
                if (typeof code === 'string') {
                    code = code.replace(/name\s*:\s*["'][^"']+["']/, `name: "${cleanKey}"`);
                    code = code.replace(/description\s*:\s*["'][^"']+["']/, `description: "${cleanKey}"`);
                }
            }
            cleanedPrimary[cleanKey] = code;
        }
        if (sanitized) {
            primary = cleanedPrimary;
            try { this._savePrimary(primary, 'indicators'); } catch (_) {}

            try {
                let favs = JSON.parse(localStorage.getItem('tv_favorite_indicators') || '[]');
                if (Array.isArray(favs)) {
                    let updatedFavs = favs.map(f => window.sanitizeIndicatorName(f));
                    localStorage.setItem('tv_favorite_indicators', JSON.stringify(updatedFavs));
                }
            } catch (_) {}
        }

        return primary;
    },

    saveIndicator: function(name, code, existingName = null) {
        if (!name || typeof name !== 'string') return;
        const current = this.getIndicators();
        if (existingName && existingName !== name && current[existingName]) {
            delete current[existingName];
        }
        current[name] = code;

        try {
            this._savePrimary(current, 'indicator');
            this._recordArchive(current, `Saved "${name}"`);
            try {
                const meta = JSON.parse(localStorage.getItem('tv_scripts_metadata') || '{}');
                meta[name] = { updatedAt: Date.now(), createdAt: (existingName && meta[existingName]?.createdAt) || meta[name]?.createdAt || Date.now() };
                if (existingName && existingName !== name && meta[existingName]) delete meta[existingName];
                window.__tvSafeSet('tv_scripts_metadata', JSON.stringify(meta), 'script metadata');
            } catch (_) {}
        } catch (e) {
            console.error("[TVLocalStore] Failed to save indicator:", e);
            window.TVStorageVault?.notifySaveFailure('indicator', e);
            throw e;
        }
        return current;
    },

    deleteIndicator: function(name) {
        if (!name) return;
        const current = this.getIndicators();
        if (current[name]) {
            this._recordArchive(current, `Pre-delete "${name}"`);
            delete current[name];
            try {
                this._savePrimary(current, 'indicator');
                try {
                    const meta = JSON.parse(localStorage.getItem('tv_scripts_metadata') || '{}');
                    if (meta[name]) { delete meta[name]; window.__tvSafeSet('tv_scripts_metadata', JSON.stringify(meta), 'script metadata'); }
                } catch (_) {}
            } catch (e) {
                console.error("[TVLocalStore] Failed to delete indicator:", e);
                window.TVStorageVault?.notifySaveFailure('indicator delete', e);
                throw e;
            }
        }
        return current;
    },

    exportBackupJson: function() {
        const indicators = this.getIndicators();
        const exportData = {
            version: 1,
            exportedAt: new Date().toISOString(),
            scripts: indicators
        };
        const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `tradingview_local_indicators_${Date.now()}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    },

    importBackupJson: function(jsonString) {
        try {
            const data = JSON.parse(jsonString);
            const scripts = data.scripts || data;
            if (typeof scripts !== 'object' || scripts === null || Array.isArray(scripts)) {
                throw new Error("Invalid backup format: expected an object of scripts.");
            }
            const current = this.getIndicators();
            let count = 0;
            for (const [name, code] of Object.entries(scripts)) {
                if (typeof code === 'string' && code.trim().length > 0) {
                    current[name] = code;
                    count++;
                }
            }
            this._savePrimary(current, 'backup import');
            this._recordArchive(current, `Imported ${count} scripts`);
            return { success: true, count };
        } catch (e) {
            return { success: false, error: e.message };
        }
    },

    _recordArchive: function(data, reason) {
        try { window.__tvStorageBoot.appendIndicatorArchive(data, reason); } catch (_) {}
    }
};

window.getCustomIndicators = function (PineJS) {
    return new Promise((resolve, reject) => {
        let hardcodedIndicators = [
            {
                name: "Trade Flow Highlight",
                metainfo: {
                    _metainfoVersion: 52,
                    isTVScript: false,
                    is_hidden_study: true,
                    is_price_study: true,
                    format: { type: "inherit" },
                    defaults: {
                        styles: {
                            plot_bg: { transparency: 84, visible: true }
                        },
                        palettes: {
                            pal_bg: {
                                colors: {
                                    0: { color: "#089981", width: 1, style: 0 },
                                    1: { color: "#f23645", width: 1, style: 0 },
                                    2: { color: "#2962ff", width: 1, style: 0 }
                                }
                            }
                        },
                        inputs: {
                            from_sec: 0,
                            to_sec: 0,
                            color_idx: 0,
                            res_sec: 300
                        }
                    },
                    plots: [
                        { id: "plot_bg", type: "bg_colorer", palette: "pal_bg" }
                    ],
                    palettes: {
                        pal_bg: {
                            colors: {
                                0: { name: "Win Profit" },
                                1: { name: "Loss" },
                                2: { name: "Open Campaign" }
                            },
                            valToIndex: { 0: 0, 1: 1, 2: 2 }
                        }
                    },
                    styles: {
                        plot_bg: { title: "Trade Range Background" }
                    },
                    description: "Trade Flow Highlight",
                    shortDescription: "Trade Flow",
                    inputs: [
                        { id: "from_sec", name: "From (Unix Sec)", defval: 0, type: "integer", min: 0, max: 1e12 },
                        { id: "to_sec", name: "To (Unix Sec)", defval: 0, type: "integer", min: 0, max: 1e12 },
                        { id: "color_idx", name: "Color Index", defval: 0, type: "integer", min: 0, max: 2 },
                        { id: "res_sec", name: "Bar Seconds", defval: 300, type: "integer", min: 1, max: 1e8 }
                    ],
                    id: "Trade_Flow_Highlight@tv-basicstudies-1",
                    scriptIdPart: "",
                    name: "Trade Flow Highlight"
                },
                constructor: function () {
                    this.init = function (ctx, get_input) {
                        this._context = ctx;
                        this._input = get_input;
                    };
                    this.main = function (ctx, get_input) {
                        this._context = ctx || this._context;
                        this._input = get_input || this._input;
                        var fromSec = Number(this._input(0) || 0);
                        var toSec = Number(this._input(1) || 0);
                        var colorIdx = Number(this._input(2) || 0);
                        var resSec = Math.max(1, Number(this._input(3) || 300));
                        var rawTime = Number(PineJS.Std.time(this._context) || 0);
                        var barSec = rawTime > 1e11 ? Math.floor(rawTime / 1000) : Math.floor(rawTime);
                        if (fromSec > 0 && toSec >= fromSec && (barSec + resSec) > fromSec && barSec <= toSec) {
                            return [colorIdx];
                        }
                        return [NaN];
                    };
                }
            },
            {
                name: "SuperTrend Custom",
                metainfo: {
                    _metainfoVersion: 52,
                    isTVScript: false,
                    is_hidden_study: false,
                    defaults: {
                        styles: {
                            plot_up: { plottype: 7, linewidth: 1, color: "#089981" },
                            plot_down: { plottype: 7, linewidth: 1, color: "#f23645" },
                            plot_mid: { plottype: 0, linewidth: 1, color: "#000000" },
                            plot_buy_circle: { plottype: "shape_circle", location: "Absolute", color: "#089981", size: "auto" },
                            plot_buy_label: { plottype: "shape_label_up", location: "Absolute", color: "#089981", textColor: "#ffffff", size: "auto" },
                            plot_sell_circle: { plottype: "shape_circle", location: "Absolute", color: "#f23645", size: "auto" },
                            plot_sell_label: { plottype: "shape_label_down", location: "Absolute", color: "#f23645", textColor: "#ffffff", size: "auto" }
                        },
                        inputs: {
                            in_period: 10,
                            in_source: "hl2",
                            in_multiplier: 3.0,
                            in_changeATR: true,
                            in_showSignals: true,
                            in_highlighting: true
                        },
                        filledAreasStyle: {
                            fill_up: { color: "#089981", transparency: 95, visible: true },
                            fill_down: { color: "#f23645", transparency: 95, visible: true }
                        }
                    },
                    plots: [
                        { id: "plot_up", type: "line" },
                        { id: "plot_down", type: "line" },
                        { id: "plot_mid", type: "line" },
                        { id: "plot_buy_circle", type: "shapes" },
                        { id: "plot_buy_label", type: "shapes" },
                        { id: "plot_sell_circle", type: "shapes" },
                        { id: "plot_sell_label", type: "shapes" }
                    ],
                    styles: {
                        plot_up: { title: "Up Trend", histogramBase: 0, joinPoints: false },
                        plot_down: { title: "Down Trend", histogramBase: 0, joinPoints: false },
                        plot_mid: { title: "Body Middle", isHidden: true, display: 0 },
                        plot_buy_circle: { title: "UpTrend Begins", isHidden: false },
                        plot_buy_label: { title: "Buy Label", isHidden: false, text: "Buy" },
                        plot_sell_circle: { title: "DownTrend Begins", isHidden: false },
                        plot_sell_label: { title: "Sell Label", isHidden: false, text: "Sell" }
                    },
                    description: "SuperTrend Custom",
                    shortDescription: "SuperTrend Custom",
                    is_price_study: true,
                    inputs: [
                        { id: "in_period", name: "ATR Period", defval: 10, type: "integer", min: 1 },
                        { id: "in_source", name: "Source", defval: "hl2", type: "source", options: ["open", "high", "low", "close", "hl2", "hlc3", "ohlc4"] },
                        { id: "in_multiplier", name: "ATR Multiplier", defval: 3.0, type: "float", min: 0.1, step: 0.1 },
                        { id: "in_changeATR", name: "Change ATR Calculation Method ?", defval: true, type: "bool" },
                        { id: "in_showSignals", name: "Show Buy/Sell Signals ?", defval: true, type: "bool" },
                        { id: "in_highlighting", name: "Highlighter On/Off ?", defval: true, type: "bool" }
                    ],
                    filledAreas: [
                        { id: "fill_up", objAId: "plot_up", objBId: "plot_mid", type: "plot_plot", title: "UpTrend Highlighter" },
                        { id: "fill_down", objAId: "plot_down", objBId: "plot_mid", type: "plot_plot", title: "DownTrend Highlighter" }
                    ],
                    id: "SuperTrend_Custom@tv-basicstudies-1",
                    scriptIdPart: "",
                    name: "SuperTrend Custom",
                    format: { precision: 2, type: "price" }
                },
                constructor: function () {
                    this.init = function(ctx, get_input) {
                        this._context = ctx;
                        this._input = get_input;
                    };

                    this.main = function (ctx, get_input) {
                        this._context = ctx || this._context;
                        this._input = get_input || this._input;
                        
                        var periods = this._input(0);
                        var sourceStr = this._input(1);
                        var multiplier = this._input(2);
                        var changeATR = this._input(3);
                        var showSignals = this._input(4);
                        var highlighting = this._input(5);

                        var high = PineJS.Std.high(this._context);
                        var low = PineJS.Std.low(this._context);
                        var close = PineJS.Std.close(this._context);
                        var open = PineJS.Std.open(this._context);
                        
                        var hl2 = (high + low) / 2.0;
                        var hlc3 = (high + low + close) / 3.0;
                        var ohlc4 = (open + high + low + close) / 4.0;
                        
                        var srcVal = hl2;
                        if (sourceStr === "open") srcVal = open;
                        else if (sourceStr === "high") srcVal = high;
                        else if (sourceStr === "low") srcVal = low;
                        else if (sourceStr === "close") srcVal = close;
                        else if (sourceStr === "hlc3") srcVal = hlc3;
                        else if (sourceStr === "ohlc4") srcVal = ohlc4;

                        var prev_close = this._context.new_var(close).get(1);
                        if (isNaN(prev_close)) prev_close = close;

                        var tr = Math.max(
                            high - low,
                            Math.abs(high - prev_close),
                            Math.abs(low - prev_close)
                        );

                        var trSeries = this._context.new_var(tr);
                        
                        var atrVal;
                        if (changeATR) {
                            atrVal = PineJS.Std.rma(trSeries, periods, this._context);
                        } else {
                            atrVal = PineJS.Std.sma(trSeries, periods, this._context);
                        }

                        var upVal = srcVal - (multiplier * atrVal);
                        var dnVal = srcVal + (multiplier * atrVal);
                        
                        var final_upper = this._context.new_var();
                        var final_lower = this._context.new_var();
                        var trend = this._context.new_var();
                        
                        var prev_final_upper = final_upper.get(1);
                        var prev_final_lower = final_lower.get(1);
                        var prev_trend = trend.get(1);

                        if (isNaN(prev_final_upper)) prev_final_upper = upVal;
                        if (isNaN(prev_final_lower)) prev_final_lower = dnVal;
                        if (isNaN(prev_trend)) prev_trend = 1;

                        var curr_up = (prev_close > prev_final_upper) ? Math.max(upVal, prev_final_upper) : upVal;
                        var curr_dn = (prev_close < prev_final_lower) ? Math.min(dnVal, prev_final_lower) : dnVal;

                        final_upper.set(curr_up);
                        final_lower.set(curr_dn);

                        var curr_trend = prev_trend;
                        if (curr_trend === -1 && close > prev_final_lower) {
                            curr_trend = 1;
                        } else if (curr_trend === 1 && close < prev_final_upper) {
                            curr_trend = -1;
                        }
                        trend.set(curr_trend);

                        var buySignal = (curr_trend === 1 && prev_trend === -1);
                        var sellSignal = (curr_trend === -1 && prev_trend === 1);

                        var upPlot = curr_trend === 1 ? curr_up : NaN;
                        var dnPlot = curr_trend === 1 ? NaN : curr_dn;
                        var mPlot = highlighting ? ohlc4 : NaN;

                        var buyCircle = buySignal ? curr_up : NaN;
                        var buyLabel = (buySignal && showSignals) ? curr_up : NaN;
                        
                        var sellCircle = sellSignal ? curr_dn : NaN;
                        var sellLabel = (sellSignal && showSignals) ? curr_dn : NaN;

                        return [
                            { value: upPlot },
                            { value: dnPlot },
                            { value: mPlot },
                            { value: buyCircle },
                            { value: buyLabel },
                            { value: sellCircle },
                            { value: sellLabel }
                        ];
                    };
                }
            },
            {
                name: "5 EMA Crossover",
                metainfo: {
                    _metainfoVersion: 52,
                    isTVScript: false,
                    is_hidden_study: false,
                    defaults: {
                        styles: {
                            plot_ema1: { plottype: 0, linewidth: 1, color: "#000000", linestyle: 0, visible: true, trackPrice: false },
                            plot_ema2: { plottype: 0, linewidth: 1, color: "#4CAF50", linestyle: 0, visible: true, trackPrice: false },
                            plot_ema3: { plottype: 0, linewidth: 1, color: "#F44336", linestyle: 0, visible: true, trackPrice: false },
                            plot_ema4: { plottype: 0, linewidth: 1, color: "#FF9800", linestyle: 0, visible: true, trackPrice: false },
                            plot_ema5: { plottype: 0, linewidth: 1, color: "#2196F3", linestyle: 0, visible: true, trackPrice: false },
                            plot_cross_up: { plottype: 3, linewidth: 6, color: "#2962FF", linestyle: 0, visible: true, trackPrice: false },
                            plot_cross_dn: { plottype: 3, linewidth: 6, color: "#FF00FF", linestyle: 0, visible: true, trackPrice: false }
                        },
                        inputs: {
                            len1: 3,
                            len2: 30,
                            len3: 50,
                            len4: 100,
                            len5: 200
                        }
                    },
                    plots: [
                        { id: "plot_ema1", type: "line" },
                        { id: "plot_ema2", type: "line" },
                        { id: "plot_ema3", type: "line" },
                        { id: "plot_ema4", type: "line" },
                        { id: "plot_ema5", type: "line" },
                        { id: "plot_cross_up", type: "line" },
                        { id: "plot_cross_dn", type: "line" }
                    ],
                    styles: {
                        plot_ema1: { title: "EMA 3", isHidden: false, histogramBase: 0 },
                        plot_ema2: { title: "EMA 30", isHidden: false, histogramBase: 0 },
                        plot_ema3: { title: "EMA 50", isHidden: false, histogramBase: 0 },
                        plot_ema4: { title: "EMA 100", isHidden: false, histogramBase: 0 },
                        plot_ema5: { title: "EMA 200", isHidden: false, histogramBase: 0 },
                        plot_cross_up: { title: "Cross Up", isHidden: false, histogramBase: 0 },
                        plot_cross_dn: { title: "Cross Down", isHidden: false, histogramBase: 0 }
                    },
                    description: "5 EMA Crossover",
                    shortDescription: "5 EMAs",
                    is_price_study: true,
                    inputs: [
                        { id: "len1", name: "EMA 1 Length", defval: 3, type: "integer", min: 1 },
                        { id: "len2", name: "EMA 2 Length", defval: 30, type: "integer", min: 1 },
                        { id: "len3", name: "EMA 3 Length", defval: 50, type: "integer", min: 1 },
                        { id: "len4", name: "EMA 4 Length", defval: 100, type: "integer", min: 1 },
                        { id: "len5", name: "EMA 5 Length", defval: 200, type: "integer", min: 1 }
                    ],
                    id: "5_EMA_Crossover@tv-basicstudies-1",
                    scriptIdPart: "",
                    name: "5 EMA Crossover",
                    format: { type: "price", precision: 2 }
                },
                constructor: function() {
                    this.init = function(ctx, get_input) {
                        this._context = ctx;
                        this._input = get_input;
                    };
                    this.main = function(ctx, get_input) {
                        this._context = ctx || this._context;
                        this._input = get_input || this._input;
                        
                        var len1 = this._input(0);
                        var len2 = this._input(1);
                        var len3 = this._input(2);
                        var len4 = this._input(3);
                        var len5 = this._input(4);
                        
                        var close = PineJS.Std.close(this._context);
                        var closeSeries = this._context.new_var(close);
                        
                        var ema1 = PineJS.Std.ema(closeSeries, len1, this._context);
                        var ema2 = PineJS.Std.ema(closeSeries, len2, this._context);
                        var ema3 = PineJS.Std.ema(closeSeries, len3, this._context);
                        var ema4 = PineJS.Std.ema(closeSeries, len4, this._context);
                        var ema5 = PineJS.Std.ema(closeSeries, len5, this._context);
                        
                        var ema1Series = this._context.new_var(ema1);
                        var ema2Series = this._context.new_var(ema2);
                        
                        var ema1_prev = ema1Series.get(1);
                        var ema2_prev = ema2Series.get(1);
                        
                        var crossUp = false;
                        var crossDn = false;
                        
                        if (!isNaN(ema1) && !isNaN(ema2) && !isNaN(ema1_prev) && !isNaN(ema2_prev)) {
                            if (ema1_prev <= ema2_prev && ema1 > ema2) {
                                crossUp = true;
                            } else if (ema1_prev >= ema2_prev && ema1 < ema2) {
                                crossDn = true;
                            }
                        }
                        
                        var plotUp = crossUp ? ema1 : NaN;
                        var plotDn = crossDn ? ema1 : NaN;
                        
                        return [
                            { value: ema1 },
                            { value: ema2 },
                            { value: ema3 },
                            { value: ema4 },
                            { value: ema5 },
                            { value: plotUp },
                            { value: plotDn }
                        ];
                    };
                }
            },
            {
                name: "SuperTrend Strategy (Trade Chains)",
                metainfo: {
                    _metainfoVersion: 52,
                    isTVScript: false,
                    is_hidden_study: false,
                    defaults: {
                        styles: {
                            plot_up: { plottype: 7, linewidth: 2, color: "#089981" },
                            plot_down: { plottype: 7, linewidth: 2, color: "#f23645" },
                            plot_buy_label: { plottype: "shape_label_up", location: "BelowBar", color: "#089981", textColor: "#ffffff", size: "auto" },
                            plot_sell_label: { plottype: "shape_label_down", location: "AboveBar", color: "#f23645", textColor: "#ffffff", size: "auto" }
                        },
                        inputs: {
                            in_period: 10,
                            in_multiplier: 3.0
                        }
                    },
                    plots: [
                        { id: "plot_up", type: "line" },
                        { id: "plot_down", type: "line" },
                        { id: "plot_buy_label", type: "shapes" },
                        { id: "plot_sell_label", type: "shapes" }
                    ],
                    styles: {
                        plot_up: { title: "Up Trend", histogramBase: 0, joinPoints: false },
                        plot_down: { title: "Down Trend", histogramBase: 0, joinPoints: false },
                        plot_buy_label: { title: "Buy Signal (Chain Entry)", isHidden: false, text: "Buy" },
                        plot_sell_label: { title: "Sell Signal (Chain Exit)", isHidden: false, text: "Sell" }
                    },
                    description: "SuperTrend Strategy (Trade Chains)",
                    shortDescription: "SuperTrend Strat",
                    is_price_study: true,
                    inputs: [
                        { id: "in_period", name: "ATR Period", defval: 10, type: "integer", min: 1 },
                        { id: "in_multiplier", name: "ATR Multiplier", defval: 3.0, type: "float", min: 0.1, step: 0.1 }
                    ],
                    id: "SuperTrend_Strategy@tv-basicstudies-1",
                    scriptIdPart: "",
                    name: "SuperTrend Strategy (Trade Chains)",
                    format: { precision: 2, type: "price" }
                },
                constructor: function () {
                    this.init = function(ctx, get_input) {
                        this._context = ctx;
                        this._input = get_input;
                        this._chainCounter = 1;
                    };

                    this.main = function (ctx, get_input) {
                        this._context = ctx || this._context;
                        this._input = get_input || this._input;
                        
                        var periods = this._input(0);
                        var multiplier = this._input(1);

                        var high = PineJS.Std.high(this._context);
                        var low = PineJS.Std.low(this._context);
                        var close = PineJS.Std.close(this._context);
                        var hl2 = (high + low) / 2.0;

                        var prev_close = this._context.new_var(close).get(1);
                        if (isNaN(prev_close)) prev_close = close;

                        var tr = Math.max(
                            high - low,
                            Math.abs(high - prev_close),
                            Math.abs(low - prev_close)
                        );

                        var trSeries = this._context.new_var(tr);
                        var atrVal = PineJS.Std.rma(trSeries, periods, this._context);

                        var upVal = hl2 - (multiplier * atrVal);
                        var dnVal = hl2 + (multiplier * atrVal);
                        
                        var final_upper = this._context.new_var();
                        var final_lower = this._context.new_var();
                        var trend = this._context.new_var();
                        
                        var prev_final_upper = final_upper.get(1);
                        var prev_final_lower = final_lower.get(1);
                        var prev_trend = trend.get(1);

                        if (isNaN(prev_final_upper)) prev_final_upper = upVal;
                        if (isNaN(prev_final_lower)) prev_final_lower = dnVal;
                        if (isNaN(prev_trend)) prev_trend = 1;

                        var curr_up = (prev_close > prev_final_upper) ? Math.max(upVal, prev_final_upper) : upVal;
                        var curr_dn = (prev_close < prev_final_lower) ? Math.min(dnVal, prev_final_lower) : dnVal;

                        final_upper.set(curr_up);
                        final_lower.set(curr_dn);

                        var curr_trend = prev_trend;
                        if (curr_trend === -1 && close > prev_final_lower) {
                            curr_trend = 1;
                        } else if (curr_trend === 1 && close < prev_final_upper) {
                            curr_trend = -1;
                        }
                        trend.set(curr_trend);

                        var buySignal = (curr_trend === 1 && prev_trend === -1);
                        var sellSignal = (curr_trend === -1 && prev_trend === 1);

                        if (!this._chainCounter) this._chainCounter = 1;

                        // Strategy Trade Chain Execution
                        if (this.strategy) {
                            if (buySignal) {
                                this.strategy.buy({
                                    id: this._chainCounter,
                                    price: close,
                                    qty: 1,
                                    tag: "SuperTrend Bullish Entry"
                                });
                            } else if (sellSignal) {
                                this.strategy.sell({
                                    id: this._chainCounter,
                                    price: close,
                                    qty: 1,
                                    isEnd: true,
                                    tag: "SuperTrend Bearish Exit"
                                });
                                this._chainCounter++;
                            }
                        }

                        var upPlot = curr_trend === 1 ? curr_up : NaN;
                        var dnPlot = curr_trend === 1 ? NaN : curr_dn;

                        var buyPlotVal = buySignal ? 1 : NaN;
                        var sellPlotVal = sellSignal ? 1 : NaN;

                        return [
                            { value: upPlot },
                            { value: dnPlot },
                            { value: buyPlotVal },
                            { value: sellPlotVal }
                        ];
                    };
                }
            }
        ];

        let localIndicators = [];
        try {
            const stored = (window.TVLocalStore ? window.TVLocalStore.getIndicators() : JSON.parse(localStorage.getItem('tv_local_indicators') || '{}'));
            let storageNeedsResave = false;

            for (let key in stored) {
                try {
                    let code = stored[key];
                    if (!code || typeof code !== 'string') continue;

                    const factory = new Function('PineJS', 'return (' + code + ');');
                    const indicatorObj = factory(PineJS);
                    if (indicatorObj && (indicatorObj.name || (indicatorObj.metainfo && indicatorObj.metainfo.description))) {
                        indicatorObj._sourceType = 'local';
                        indicatorObj._isLocal = true;

                        if (!indicatorObj.metainfo) indicatorObj.metainfo = {};

                        // 1. Version extraction & persistence
                        let scriptVer = indicatorObj.version || indicatorObj.metainfo.version;
                        if (!scriptVer && typeof code === 'string') {
                            const mVer = code.match(/version\s*:\s*["']([^"']+)["']/i) || code.match(/\b(?:v|Version\s*:?\s*)(\d+(\.\d+)+)\b/i);
                            if (mVer && mVer[1]) scriptVer = mVer[1];
                        }
                        if (scriptVer) {
                            indicatorObj.version = scriptVer;
                            indicatorObj.metainfo.version = scriptVer;
                        }

                        // 2. Canonical unversioned name & shortDescription (rendered on screen in chart status line)
                        const cleanName = (indicatorObj.name || indicatorObj.metainfo.description || key).replace(/\s*\([vV]?\d+(\.\d+)*\)/i, '').trim();
                        indicatorObj.name = cleanName;
                        if (!indicatorObj.metainfo.shortDescription) {
                            indicatorObj.metainfo.shortDescription = cleanName;
                        }

                        // 3. Full description with version (rendered on chart legend hover tooltip)
                        if (scriptVer) {
                            const verTag = scriptVer.startsWith('v') || scriptVer.startsWith('V') ? scriptVer : `v${scriptVer}`;
                            indicatorObj.metainfo.description = `${cleanName} (${verTag})`;
                        } else {
                            if (!indicatorObj.metainfo.description) {
                                indicatorObj.metainfo.description = cleanName;
                            }
                        }

                        // 4. Guarantee DETERMINISTIC, STABLE metainfo.id (CRITICAL: NEVER use Date.now() on reload!)
                        // If already defined, preserve it so active chart studies restore without "study not found" errors
                        if (!indicatorObj.metainfo.id) {
                            const clean = cleanName.replace(/[^a-zA-Z0-9]/g, '_').replace(/^_+|_+$/g, '');
                            const stableLocalId = `${clean || 'Custom_Study'}_Local@tv-basicstudies-1`;
                            indicatorObj.metainfo.id = stableLocalId;
                            if (window.injectStudyMetaId) {
                                code = window.injectStudyMetaId(code, stableLocalId);
                                stored[key] = code;
                                storageNeedsResave = true;
                            }
                        }

                        const isStrat = key.includes("Strategy") || (window.isStrategyScript && window.isStrategyScript(code));
                        indicatorObj.isStrategy = isStrat;
                        indicatorObj._isStrat = isStrat;
                        localIndicators.push(indicatorObj);
                    }
                } catch (e) {
                    console.error("Failed to parse local indicator:", key, e);
                }
            }

            if (storageNeedsResave && window.TVLocalStore) {
                try { window.TVLocalStore._savePrimary(stored, 'indicators'); } catch (_) {}
            }
        } catch (e) {
            console.error("Failed to read tv_local_indicators", e);
        }

        let remoteIndicators = [];
        if (window.ScriptRepoManager && typeof window.ScriptRepoManager.getRemotePineJSIndicators === 'function') {
            try {
                remoteIndicators = window.ScriptRepoManager.getRemotePineJSIndicators(PineJS);
            } catch (e) {
                console.error("Failed to load remote indicators:", e);
            }
        }

        hardcodedIndicators.forEach(ind => {
            ind._sourceType = 'default';
            ind._isDefault = true;
            if (ind.name === "SuperTrend Strategy (Trade Chains)") {
                ind.isStrategy = true;
                ind._isStrat = true;
            } else {
                ind.isStrategy = false;
                ind._isStrat = false;
            }
        });

        const allList = [...hardcodedIndicators, ...localIndicators, ...remoteIndicators];
        
        // Standardize shortDescription (for on-screen status line) and description (for hover tooltip with version)
        allList.forEach(ind => {
            if (!ind || !ind.metainfo) return;
            const scriptVer = ind.version || ind.metainfo.version;
            const cleanName = (ind.name || ind.metainfo.description || "").replace(/\s*\([vV]?\d+(\.\d+)*\)/i, '').trim();
            if (cleanName && !ind.name) ind.name = cleanName;
            if (!ind.metainfo.shortDescription || ind.metainfo.shortDescription === ind.metainfo.description) {
                ind.metainfo.shortDescription = cleanName;
            }
            if (scriptVer) {
                const verTag = scriptVer.startsWith('v') || scriptVer.startsWith('V') ? scriptVer : `v${scriptVer}`;
                if (!ind.metainfo.description || !ind.metainfo.description.includes(verTag)) {
                    ind.metainfo.description = `${cleanName} (${verTag})`;
                }
            } else if (!ind.metainfo.description) {
                ind.metainfo.description = cleanName;
            }
        });

        // Wrap study constructors: StrategyEngine for strategies + shape/timer churn guard for ALL custom studies
        allList.forEach(ind => {
            if (!ind || !ind.constructor) return;
            const fnStr = ind.constructor.toString();
            const isStrat = ind.isStrategy === true ||
                            ind._isStrat === true ||
                            (ind.name && ind.name.toLowerCase().includes('strategy')) ||
                            (window.isStrategyScript && window.isStrategyScript(fnStr));

            const origConstructor = ind.constructor;
            ind.constructor = function() {
                const instance = new origConstructor();
                let lastBarN = -1, lastRenderAt = 0, visBound = false, pendingVis = false;
                if (typeof instance.init === 'function' && !instance._tvInitGuarded) {
                    instance._tvInitGuarded = true;
                    const origStdInit = instance.init.bind(instance);
                    instance.init = function(...iArgs) {
                        lastBarN = -1; lastRenderAt = 0;
                        try { if (typeof window !== 'undefined' && window.TVStudyDraw?.beginGeneration) window.TVStudyDraw.beginGeneration(instance); } catch (_) {}
                        return origStdInit(...iArgs);
                    };
                }
                if (typeof instance.renderDrawings === 'function' && !instance._tvRenderGuarded) {
                    instance._tvRenderGuarded = true;
                    const origRender = instance.renderDrawings.bind(instance);
                    instance.renderDrawings = function(...rArgs) {
                        if (instance._isDestroyed) {
                            if (instance._heartbeatInterval) { clearInterval(instance._heartbeatInterval); instance._heartbeatInterval = null; }
                            return;
                        }
                        if (typeof document !== 'undefined' && document.hidden) {
                            if (!pendingVis) {
                                pendingVis = true;
                                if (!visBound && typeof window !== 'undefined') {
                                    visBound = true;
                                    const onVis = () => {
                                        if (document.hidden) return;
                                        window.removeEventListener('visibilitychange', onVis);
                                        visBound = false;
                                        if (pendingVis && !instance._isDestroyed) { pendingVis = false; origRender(...rArgs); }
                                    };
                                    window.addEventListener('visibilitychange', onVis);
                                }
                            }
                            return;
                        }
                        const curBarN = (instance.barTimes?.length || instance.times?.length || instance.bars?.length || 0);
                        const now = Date.now();
                        if (curBarN === lastBarN && lastRenderAt && (now - lastRenderAt) < 1500) return;
                        lastBarN = curBarN;
                        lastRenderAt = now;
                        return origRender(...rArgs);
                    };
                }
                const _capStudyArrs = (inst, maxLen = 300) => {
                    const pushKeys = ['swingHighs','swingLows','breakouts','swingLabels','equalHighsLows','bu_ob_boxes','bu_bb_boxes','be_ob_boxes','be_bb_boxes','msbLines','msbLabels','zigzags','low_points','high_points','brokenChannels','signals','_volBars','upperPivots','lowerPivots','boxes'];
                    const unshiftKeys = ['fairValueGaps','swingOrderBlocks','internalOrderBlocks','channels','pZigzagLines','pZigzagLabels','pivotvals','pivotlocs'];
                    for (let i = 0; i < pushKeys.length; i++) {
                        const a = inst[pushKeys[i]];
                        if (Array.isArray(a) && a.length > maxLen + 60) inst[pushKeys[i]] = maxLen === 0 ? [] : a.slice(a.length - maxLen);
                    }
                    for (let i = 0; i < unshiftKeys.length; i++) {
                        const a = inst[unshiftKeys[i]];
                        if (Array.isArray(a) && a.length > (maxLen === 0 ? 0 : maxLen + 60)) a.length = maxLen;
                    }
                };
                if (typeof window !== 'undefined' && window.TVStudyDraw?.registerStudyMeta) {
                    try { window.TVStudyDraw.registerStudyMeta(instance, ind); } catch (_) {}
                }
                if (typeof instance.main === 'function' && !isStrat && !instance._tvMainCapped) {
                    instance._tvMainCapped = true;
                    const origStudyMain = instance.main;
                    let _capTick = 0;
                    instance.main = function(...mArgs) {
                        const res = origStudyMain.apply(this, mArgs);
                        if (((++_capTick) & 63) === 0) _capStudyArrs(this);
                        return res;
                    };
                }
                const origDestroy = typeof instance.destroy === 'function' ? instance.destroy.bind(instance) : null;
                instance.destroy = function(...dArgs) {
                    instance._isDestroyed = true;
                    try { if (instance._heartbeatInterval) { clearInterval(instance._heartbeatInterval); instance._heartbeatInterval = null; } } catch (_) {}
                    try { if (instance._renderTimer) { clearTimeout(instance._renderTimer); instance._renderTimer = null; } } catch (_) {}
                    try { if (typeof window !== 'undefined' && window.TVStudyDraw?.destroyInstance) window.TVStudyDraw.destroyInstance(instance); } catch (_) {}
                    if (origDestroy) { try { origDestroy(...dArgs); } catch (_) {} }
                    try {
                        instance.bars = []; instance.barTimes = []; instance.times = []; instance._drawnShapeIds = [];
                        instance.highs = []; instance.lows = []; instance.opens = []; instance.closes = [];
                        instance.parsedHighs = []; instance.parsedLows = []; instance.trHistory = []; instance.atrHistory = [];
                        _capStudyArrs(instance, 0);
                    } catch (_) {}
                };
                if (isStrat && window.StrategyEngine) {
                    const sc = window.StrategyEngine.getOrCreateContext(ind.name);
                    sc.indicatorMeta = ind.metainfo; instance.strategy = sc;
                    let barCount = 0;
                    const origInit = instance.init;
                    instance.init = function(ctx, get_input) { barCount = 0; if (instance.strategy) instance.strategy.reset(); if (origInit) origInit.call(instance, ctx, get_input); };
                    const origMain = instance.main;
                    instance.main = function(ctx, get_input) {
                        instance._context = ctx || instance._context;
                        if (instance.strategy) {
                            let time = 0, open = 0, high = 0, low = 0, close = 0, volume = 0;
                            try { time = PineJS.Std.time(instance._context); open = PineJS.Std.open(instance._context); high = PineJS.Std.high(instance._context); low = PineJS.Std.low(instance._context); close = PineJS.Std.close(instance._context); volume = PineJS.Std.volume(instance._context); } catch(_) {}
                            instance.strategy.onBarStart(barCount++, { time, open, high, low, close, volume });
                        }
                        return origMain.call(instance, ctx, get_input);
                    };
                }
                if (typeof instance.signals === 'function') { const om = instance.main; instance.main = function (c, gi) { const o = om.call(this, c, gi); window.TVIndicatorStrategy?.dispatchStudySignals?.(this, ind.name, PineJS, c, gi, o); return o; }; }
                return instance;
            };
        });

        // Backwards compatibility & version alias engine:
        // Automatically registers legacy names, versioned names, and unversioned descriptions
        // so charts and reload mechanisms calling createStudy(...) by name or description
        // never fail with "unexpected study id" errors.
        const LEGACY_STUDY_ALIASES = {
            "MA Ultimate MTF v2": [
                { name: "MA Ultimate MTF v2", id: "MA_Ultimate_MTF_v2@tv-basicstudies-1" },
                { name: "CM_Ultimate_MA_MTF_V2", id: "CM_Ultimate_MA_MTF_V2@tv-basicstudies-1" },
                { name: "CM_Ultimate_MA_MTF_V2", id: "CM_Ultimate_MA_MTF_V2_github_bunqi8_tradingview_indicators@tv-basicstudies-1" },
                { name: "UltimateMA", id: "UltimateMA@tv-basicstudies-1" }
            ],
            "SMC Major Swing Fibs": [
                { name: "SMC Major Swing Fibs", id: "SMC_Major_Swing_Fibs@tv-basicstudies-1" },
                { name: "SMC Major Swing Fibs (v1.4.0)", id: "SMC_Major_Swing_Fibs_v1_4_0@tv-basicstudies-1" },
                { name: "SMC Major Swing Fibs (v1.3.1)", id: "SMC_Major_Swing_Fibs_v1_3_1@tv-basicstudies-1" },
                { name: "SMC Major Swing Fibs (v1.3.0)", id: "SMC_Major_Swing_Fibs_v1_3_0@tv-basicstudies-1" },
                { name: "SMC Major Swing Fibs (v1.2.0)", id: "SMC_Major_Swing_Fibs_v1_2_0@tv-basicstudies-1" },
                { name: "SMC Major Swing Fibs (v1.1.0)", id: "SMC_Major_Swing_Fibs_v1_1_0@tv-basicstudies-1" },
                { name: "SMC Major Swing Fibs (v1.0.0)", id: "SMC_Major_Swing_Fibs_v1_0_0@tv-basicstudies-1" }
            ],
            "Smart Money Concepts with Fib": [
                { name: "Smart Money Concepts with Fib", id: "Smart_Money_Concepts_with_Fib@tv-basicstudies-1" },
                { name: "Smart Money Concepts with Fib (v2.3.0)", id: "Smart_Money_Concepts_with_Fib_v2_3_0@tv-basicstudies-1" },
                { name: "Smart Money Concepts with Fib (v2.2.0)", id: "Smart_Money_Concepts_with_Fib_v2_2_0@tv-basicstudies-1" },
                { name: "Smart Money Concepts with Fib (v2.1.0)", id: "Smart_Money_Concepts_with_Fib_v2_1_0@tv-basicstudies-1" },
                { name: "Smart Money Concepts with Fib (v2.0.0)", id: "Smart_Money_Concepts_with_Fib_v2_0_0@tv-basicstudies-1" }
            ],
            "Supertrend + HH/LL Flow Merged": [
                { name: "Supertrend + HH/LL Flow Merged", id: "Supertrend_HH_LL_Flow@tv-basicstudies-1" },
                { name: "Supertrend + HH/LL Flow Merged (v6.1.0)", id: "Supertrend_HH_LL_Flow_v6_1_0@tv-basicstudies-1" },
                { name: "Supertrend + HH/LL Flow Merged v6.0.2", id: "Supertrend_HH_LL_Flow_v6_0_2@tv-basicstudies-1" },
                { name: "Supertrend + HH/LL Flow Merged v6.0.2", id: "Supertrend_HH_LL_Flow_v6@tv-basicstudies-1" },
                { name: "Supertrend + HH/LL Flow Merged (v6.0.2)", id: "Supertrend_HH_LL_Flow_v6_0_2@tv-basicstudies-1" }
            ],
            "HH/LL Flow": [
                { name: "HH/LL Flow", id: "HH_LL_Flow@tv-basicstudies-1" },
                { name: "HH/LL Flow (v6.1.0)", id: "HH_LL_Flow_v6_1_0@tv-basicstudies-1" },
                { name: "HH/LL Flow v6.0.1", id: "HH_LL_Flow_v6_2@tv-basicstudies-1" },
                { name: "HH/LL Flow (v6.0.1)", id: "HH_LL_Flow_v6_2@tv-basicstudies-1" }
            ]
        };

        const aliasList = [];
        // seenDescriptions tracks ONLY actual descriptions currently registered in TradingView
        const seenDescriptions = new Set();
        allList.forEach(ind => {
            if (ind && ind.metainfo && ind.metainfo.description) {
                seenDescriptions.add(ind.metainfo.description.toLowerCase().trim());
            }
        });

        allList.forEach(ind => {
            if (!ind || !ind.metainfo) return;
            const curDesc = (ind.metainfo.description || ind.name || "").trim();
            const curName = (ind.name || curDesc).trim();

            const cleanBase = curName.replace(/\s*\([vV]?\d+(\.\d+)*\)/i, '').replace(/\s+[vV]\d+(\.\d+)*/i, '').trim();
            const cleanDesc = curDesc.replace(/\s*\([vV]?\d+(\.\d+)*\)/i, '').replace(/\s+[vV]\d+(\.\d+)*/i, '').trim();

            // 1. Explicit aliases from map
            const aliases = LEGACY_STUDY_ALIASES[curName] || LEGACY_STUDY_ALIASES[curDesc] || LEGACY_STUDY_ALIASES[cleanBase] || LEGACY_STUDY_ALIASES[cleanDesc];
            if (aliases && Array.isArray(aliases)) {
                aliases.forEach(alias => {
                    const aliasDescLower = alias.name.toLowerCase().trim();
                    if (!seenDescriptions.has(aliasDescLower)) {
                        seenDescriptions.add(aliasDescLower);
                        const isCanonicalBase = cleanBase && aliasDescLower === cleanBase.toLowerCase();
                        aliasList.push({
                            ...ind,
                            name: alias.name,
                            metainfo: {
                                ...ind.metainfo,
                                id: alias.id || `${alias.name.replace(/[^a-zA-Z0-9]/g, '_')}@tv-basicstudies-1`,
                                name: alias.name,
                                description: alias.name,
                                shortDescription: cleanBase || alias.name,
                                is_hidden_study: !isCanonicalBase
                            },
                            constructor: ind.constructor
                        });
                    }
                });
            }

            // 2. Auto-alias clean canonical name (e.g. "SMC Major Swing Fibs")
            if (cleanBase) {
                const baseLower = cleanBase.toLowerCase();
                if (!seenDescriptions.has(baseLower)) {
                    seenDescriptions.add(baseLower);
                    aliasList.push({
                        ...ind,
                        name: cleanBase,
                        metainfo: {
                            ...ind.metainfo,
                            id: `${ind.metainfo.id || cleanBase}_alias_base@tv-basicstudies-1`,
                            name: cleanBase,
                            description: cleanBase,
                            shortDescription: cleanBase,
                            is_hidden_study: false
                        },
                        constructor: ind.constructor
                    });
                }
            }

            // 3. Auto-alias unversioned description base
            if (cleanDesc && cleanDesc.toLowerCase() !== cleanBase.toLowerCase()) {
                const descLower = cleanDesc.toLowerCase();
                if (!seenDescriptions.has(descLower)) {
                    seenDescriptions.add(descLower);
                    aliasList.push({
                        ...ind,
                        name: cleanDesc,
                        metainfo: {
                            ...ind.metainfo,
                            id: `${ind.metainfo.id || cleanDesc}_alias_desc@tv-basicstudies-1`,
                            name: cleanDesc,
                            description: cleanDesc,
                            shortDescription: cleanDesc,
                            is_hidden_study: false
                        },
                        constructor: ind.constructor
                    });
                }
            }

            // 4. Auto-alias raw name if different from description and not yet registered
            if (curName) {
                const nameLower = curName.toLowerCase();
                if (!seenDescriptions.has(nameLower)) {
                    seenDescriptions.add(nameLower);
                    aliasList.push({
                        ...ind,
                        name: curName,
                        metainfo: {
                            ...ind.metainfo,
                            id: `${ind.metainfo.id || curName}_alias_name@tv-basicstudies-1`,
                            name: curName,
                            description: curName,
                            shortDescription: cleanBase || curName,
                            is_hidden_study: false
                        },
                        constructor: ind.constructor
                    });
                }
            }
        });

        allList.push(...aliasList);

        resolve(allList);
    });
};

