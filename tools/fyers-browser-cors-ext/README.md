# TV Fyers Indus Browser Helper (100% Browser-Only, Zero Bridge)

Because `https://api-t1.fyers.in/indus/*` only returns `Access-Control-Allow-Origin: https://trade.fyers.in`, Chromium blocks direct `fetch` calls from third-party origins unless header rewrite rules are active locally in your browser.

This tiny Manifest V3 extension runs **100% in your browser** (zero JS background script, zero proxy server) and rewrites CORS headers **strictly** for `https://api-t1.fyers.in/indus/*` and `https://api-t1.fyers.in/gk/*` requests initiated by your TradingView app (`bunqi8.github.io`, `*.hf.space`, `localhost`).

## Install / Update (Once per Browser)
1. Open `brave://extensions` or `chrome://extensions`.
2. Turn **Developer mode** ON.
3. Click **Load unpacked** and select `tv-app/tools/fyers-browser-cors-ext` (or click **Reload** on the extension after pulling updates).
4. Reload your TradingView tab — `indus/history` (`5S`, 20y daily, 1y intraday), `indus/data/v1/multiSymbols`, and `gk/verify_token` now return `200 OK` directly from the browser.
