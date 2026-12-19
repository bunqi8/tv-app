# FYERS WebUI CORS Relay (Cloudflare Workers Free Tier — Zero Extensions)

Runs on Cloudflare Workers free plan (`100,000 req/day`), enabling `/indus/history`, `/indus/data/v1/multiSymbols`, and `/gk/verify_token` on desktop and mobile browsers without any Chrome/Brave extension.

## Deploy in 60 Seconds
1. Cloudflare Dashboard -> **Workers & Pages** -> **Create** -> **Create Worker**.
2. Paste `tools/fyers-cors-worker/worker.js` and click **Deploy**.
3. Copy your `https://<name>.<subdomain>.workers.dev` URL.
4. In TradingView -> **Fyers Broker** -> **Auto-Refresh & Engine** -> paste it into **Indus WebUI / 5S CORS Relay URL** and save.
5. *(Optional)* Add secret variable `RELAY_SHARED_KEY` in Worker Settings and paste the matching key in Settings.

## Security Model
- Rejects (`403`) any `Origin` outside `https://bunqi8.github.io`, `https://bunqi8-tv-app*.hf.space`, and `http://localhost:*`.
- Only accepts `GET`/`OPTIONS` to exact `/indus/history`, `/indus/data/v1/multiSymbols`, `/gk/verify_token` upstream paths (`redirect: 'manual'`).
- Stores zero tokens/cookies and strips `Cookie` & `Set-Cookie` headers.
