(function () {
  'use strict';
  const sp = new URLSearchParams(location.search || '');
  const sym = (sp.get('symbol') || 'XAUUSD').trim() || 'XAUUSD';
  const interval = (sp.get('interval') || '5').trim() || '5';

  function buildBars(fromSec, toSec, tfMin) {
    const step = Math.max(60, tfMin * 60);
    const out = [];
    let t = Math.max(fromSec, toSec - 300 * step);
    t = Math.floor(t / step) * step;
    let p = 3700;
    while (t <= toSec && out.length < 500) {
      const d = Math.sin(out.length * 0.17) * 4.5 + Math.cos(out.length * 0.05) * 2.5;
      const o = p;
      const c = +(o + d).toFixed(2);
      const h = +(Math.max(o, c) + 2.1).toFixed(2);
      const l = +(Math.min(o, c) - 2.1).toFixed(2);
      out.push({ time: t * 1000, open: o, high: h, low: l, close: c, volume: 1000 });
      p = c;
      t += step;
    }
    return out;
  }

  const datafeed = {
    onReady: (cb) => setTimeout(() => cb({ supported_resolutions: ['1', '3', '5', '15', '60', '240', '1D'] }), 0),
    searchSymbols: (u, e, t, cb) => cb([]),
    resolveSymbol: (name, ok) => setTimeout(() => ok({
      name, ticker: name, description: name, type: 'forex', session: '24x7',
      timezone: 'Asia/Kolkata', exchange: 'BARE_TV', minmov: 1, pricescale: 100,
      has_intraday: true, supported_resolutions: ['1', '3', '5', '15', '60', '240', '1D'], data_status: 'streaming'
    }), 0),
    getBars: (info, res, params, ok) => {
      const tf = res === '1D' ? 1440 : Math.max(1, parseInt(res, 10) || 5);
      const bars = params.firstDataRequest ? buildBars(params.from, params.to, tf) : [];
      ok(bars, { noData: bars.length === 0 });
    },
    subscribeBars: () => {},
    unsubscribeBars: () => {}
  };

  function bootBareWidget() {
    if (typeof TradingView === 'undefined' || !TradingView.widget) return;
    window.tvWidget = new TradingView.widget({
      symbol: sym,
      interval,
      container: 'tv_chart_container',
      library_path: (window.TV_CHART_ENGINE_PATH) || 'chart_engine/',
      datafeed,
      locale: 'en',
      timezone: 'Asia/Kolkata',
      theme: 'Light',
      autosize: true,
      disabled_features: ['use_localstorage_for_settings', 'charting_library_debug_mode']
    });
    const exitUrl = new URL(location.href);
    exitUrl.searchParams.set('tv_tab_preview', 'feat-memory-diagnostics');
    const a = document.createElement('a');
    a.href = exitUrl.toString();
    a.textContent = 'Bare TV Frontend Only · Back';
    a.style.cssText = 'position:fixed;bottom:8px;left:8px;z-index:99999;padding:4px 9px;border-radius:6px;background:rgba(15,23,42,0.82);color:#fff;font:600 11px/1.2 -apple-system,sans-serif;text-decoration:none;';
    document.body && document.body.appendChild(a);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootBareWidget, { once: true });
  else bootBareWidget();
})();
