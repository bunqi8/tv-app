---
title: FYERS CORS Relay
emoji: 📈
colorFrom: blue
colorTo: green
sdk: docker
app_port: 7860
pinned: false
---

# Hardened FYERS WebUI CORS Relay (Docker / VPS — Zero Secrets, Zero Logs)

Strictly scoped CORS relay allowing your static TradingView frontend (`bunqi8.github.io`, `bunqi8-tv-app*.hf.space`, `localhost`) to access FYERS's three `trade.fyers.in`-only WebUI endpoints (`indus/history`, `indus/data/v1/multiSymbols`, `gk/verify_token`) across desktop and mobile browsers **without any browser extension**.

> **Hosting note:** Hugging Face Docker Spaces require HF PRO (`402 Payment Required` on free plan). Deploy this Docker container on any VPS you already run (e.g., Oracle Cloud behind HTTPS Nginx/Caddy), or use the free-tier serverless equivalent at [`tools/fyers-cors-worker/worker.js`](../fyers-cors-worker/worker.js).

## Security Guarantees
- **Strict Origin Allowlist:** Rejects (`403`) any request whose `Origin` does not match `https://bunqi8.github.io`, `https://bunqi8-tv-app*.hf.space`, or `http://localhost:*`.
- **Zero Open Proxy / SSRF:** Only `GET` and `OPTIONS` are accepted, and ONLY exact paths (`/indus/history`, `/indus/data/v1/multiSymbols`, `/gk/verify_token`) mapped to hardcoded `https://api-t1.fyers.in` upstreams (`follow_redirects=False`).
- **Zero Persistence & Zero Logging:** Runs with `--no-access-log --log-level critical`; never stores, prints, or caches user tokens, `token_id`, `Authorization` headers, symbols, cookies, or IPs.
- **Header & Cookie Hygiene:** Strips incoming `Cookie` headers and upstream `Set-Cookie` headers; sets `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.
- **Bounded Rate Limit:** Per-IP token bucket (`45 req / 10s`) with `<= 2048` tracked IPs (`O(1)` memory) and `<= 8 MB` response cap.
