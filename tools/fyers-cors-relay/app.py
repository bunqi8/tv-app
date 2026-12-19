import hmac
import os
import re
import time
from typing import Dict, List, Optional, Set, Tuple
from urllib.parse import urlencode

import httpx
from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse

UPSTREAM_BASE = "https://api-t1.fyers.in"
FYERS_ORIGIN = "https://trade.fyers.in"
FYERS_REFERER = "https://trade.fyers.in/"

MAX_QUERY_LEN = 4096
MAX_BODY_BYTES = 32 * 1024 * 1024
RATE_WINDOW_SEC = 10.0
RATE_MAX_REQ = 45
RATE_MAX_IPS = 2048

ALLOWED_ORIGIN_EXACT = {
    "https://bunqi8.github.io",
    "https://bunqi8-tv-app.hf.space",
    "https://bunqi8-tv-frontend.hf.space",
}
ALLOWED_ORIGIN_PATTERNS = (
    re.compile(r"^https://bunqi8-tv-app(?:-[a-z0-9-]+)?\.static\.hf\.space$"),
    re.compile(r"^https://bunqi8-tv-frontend(?:-[a-z0-9-]+)?\.static\.hf\.space$"),
    re.compile(r"^http://(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$"),
)

# Map both direct FYERS paths and short TV_FYERS_INDUS_PROXY paths to fixed upstream paths
ROUTE_TABLE: Dict[str, Dict] = {
    "/indus/history": {
        "upstream": "/indus/history",
        "params": {"symbol", "resolution", "from", "to", "token_id", "dataReq", "contFlag", "countback", "currencyCode"},
        "require_params": ("symbol", "resolution", "from", "to", "token_id"),
        "require_auth": True,
    },
    "/history": {
        "upstream": "/indus/history",
        "params": {"symbol", "resolution", "from", "to", "token_id", "dataReq", "contFlag", "countback", "currencyCode"},
        "require_params": ("symbol", "resolution", "from", "to", "token_id"),
        "require_auth": True,
    },
    "/indus/data/v1/multiSymbols": {
        "upstream": "/indus/data/v1/multiSymbols",
        "params": {"symbol"},
        "require_params": ("symbol",),
        "require_auth": True,
    },
    "/multiSymbols": {
        "upstream": "/indus/data/v1/multiSymbols",
        "params": {"symbol"},
        "require_params": ("symbol",),
        "require_auth": True,
    },
    "/gk/verify_token": {
        "upstream": "/gk/verify_token",
        "params": set(),
        "require_params": (),
        "require_auth": True,
    },
    "/verify_token": {
        "upstream": "/gk/verify_token",
        "params": set(),
        "require_params": (),
        "require_auth": True,
    },
    "/gk/validate_tokens": {
        "upstream": "/gk/validate_tokens",
        "params": set(),
        "require_params": (),
        "require_auth": True,
        "use_bearer": True,
        "forward_refresh": True,
        "origin": "https://login.fyers.in",
        "referer": "https://login.fyers.in/",
    },
    "/validate_tokens": {
        "upstream": "/gk/validate_tokens",
        "params": set(),
        "require_params": (),
        "require_auth": True,
        "use_bearer": True,
        "forward_refresh": True,
        "origin": "https://login.fyers.in",
        "referer": "https://login.fyers.in/",
    },
}

_RATE_BUCKETS: Dict[str, List[float]] = {}
_HTTP_CLIENT: Optional[httpx.AsyncClient] = None


def is_allowed_origin(origin: Optional[str]) -> bool:
    if not origin or not isinstance(origin, str):
        return False
    o = origin.strip()
    if o in ALLOWED_ORIGIN_EXACT:
        return True
    return any(p.match(o) for p in ALLOWED_ORIGIN_PATTERNS)


def build_cors_headers(origin: str) -> Dict[str, str]:
    return {
        "Access-Control-Allow-Origin": origin,
        "Vary": "Origin",
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Refresh_token, Content-Type, Accept, X-Relay-Key",
        "Access-Control-Expose-Headers": "Content-Type",
        "Access-Control-Max-Age": "86400",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
    }


def is_likely_jwt(val: Optional[str]) -> bool:
    if not val or not isinstance(val, str):
        return False
    s = val.strip()
    if len(s) < 20 or len(s) > 4096:
        return False
    return s.count(".") >= 2 and not re.search(r"[\r\n\s]", s)


def filter_query_params(raw_items: List[Tuple[str, str]], allowed: Set[str], required: Tuple[str, ...]) -> Optional[List[Tuple[str, str]]]:
    cleaned: List[Tuple[str, str]] = []
    present: Set[str] = set()
    for k, v in raw_items:
        if k not in allowed:
            continue
        if len(v) > 1024 or re.search(r"[\r\n\x00]", v):
            return None
        cleaned.append((k, v))
        if v.strip():
            present.add(k)
    for req in required:
        if req not in present:
            return None
    return cleaned


def allow_rate(ip: str, now: Optional[float] = None) -> bool:
    t = time.monotonic() if now is None else now
    cutoff = t - RATE_WINDOW_SEC
    if ip not in _RATE_BUCKETS and len(_RATE_BUCKETS) >= RATE_MAX_IPS:
        stale = [k for k, arr in _RATE_BUCKETS.items() if not arr or arr[-1] < cutoff]
        for k in stale[:256]:
            _RATE_BUCKETS.pop(k, None)
        if len(_RATE_BUCKETS) >= RATE_MAX_IPS:
            _RATE_BUCKETS.pop(next(iter(_RATE_BUCKETS)), None)
    arr = [ts for ts in _RATE_BUCKETS.get(ip, ()) if ts >= cutoff]
    if len(arr) >= RATE_MAX_REQ:
        _RATE_BUCKETS[ip] = arr
        return False
    arr.append(t)
    _RATE_BUCKETS[ip] = arr
    return True


def check_optional_relay_key(req: Request) -> bool:
    expected = os.environ.get("RELAY_SHARED_KEY", "").strip()
    if not expected:
        return True
    got = (req.headers.get("x-relay-key") or "").strip()
    return bool(got) and hmac.compare_digest(got, expected)


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


@app.on_event("startup")
async def _startup() -> None:
    global _HTTP_CLIENT
    _HTTP_CLIENT = httpx.AsyncClient(
        timeout=httpx.Timeout(15.0, connect=6.0),
        follow_redirects=False,
        limits=httpx.Limits(max_connections=64, max_keepalive_connections=20),
    )


@app.on_event("shutdown")
async def _shutdown() -> None:
    global _HTTP_CLIENT
    if _HTTP_CLIENT is not None:
        await _HTTP_CLIENT.aclose()
        _HTTP_CLIENT = None


@app.get("/health")
async def health() -> JSONResponse:
    return JSONResponse(
        {"status": "ok", "relay": "fyers-cors-relay", "version": "1.0.0"},
        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
    )


@app.api_route("/{full_path:path}", methods=["GET", "OPTIONS", "POST", "PUT", "DELETE", "PATCH", "HEAD"])
async def relay_endpoint(full_path: str, request: Request) -> Response:
    path = "/" + full_path.lstrip("/")
    spec = ROUTE_TABLE.get(path)
    if spec is None:
        return JSONResponse({"s": "error", "message": "not_found"}, status_code=404, headers={"Cache-Control": "no-store"})

    origin = (request.headers.get("origin") or "").strip()
    if not is_allowed_origin(origin):
        return JSONResponse({"s": "error", "message": "origin_forbidden"}, status_code=403, headers={"Cache-Control": "no-store"})

    cors_headers = build_cors_headers(origin)

    if request.method == "OPTIONS":
        return Response(status_code=204, headers=cors_headers)

    if request.method != "GET":
        return JSONResponse({"s": "error", "message": "method_not_allowed"}, status_code=405, headers=cors_headers)

    if not check_optional_relay_key(request):
        return JSONResponse({"s": "error", "message": "unauthorized_relay"}, status_code=401, headers=cors_headers)

    client_ip = (request.client.host if request.client else "") or "unknown"
    if not allow_rate(client_ip):
        return JSONResponse({"s": "error", "message": "rate_limited"}, status_code=429, headers=cors_headers)

    raw_qs = str(request.url.query or "")
    if len(raw_qs) > MAX_QUERY_LEN:
        return JSONResponse({"s": "error", "message": "query_too_large"}, status_code=400, headers=cors_headers)

    filtered = filter_query_params(list(request.query_params.multi_items()), spec["params"], spec["require_params"])
    if filtered is None:
        return JSONResponse({"s": "error", "message": "invalid_params"}, status_code=400, headers=cors_headers)

    upstream_headers: Dict[str, str] = {
        "Origin": spec.get("origin", FYERS_ORIGIN),
        "Referer": spec.get("referer", FYERS_REFERER),
        "Accept": "application/json, text/plain, */*",
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    }

    if spec["require_auth"]:
        auth_val = (request.headers.get("authorization") or "").strip()
        raw_jwt = auth_val[7:].strip() if (spec.get("use_bearer") and auth_val.lower().startswith("bearer ")) else auth_val
        if not is_likely_jwt(raw_jwt):
            return JSONResponse({"s": "error", "message": "invalid_jwt_authorization"}, status_code=401, headers=cors_headers)
        upstream_headers["Authorization"] = f"Bearer {raw_jwt}" if spec.get("use_bearer") else raw_jwt

    if spec.get("forward_refresh"):
        ref_tok = (request.headers.get("refresh_token") or "").strip()
        if is_likely_jwt(ref_tok):
            upstream_headers["Refresh_token"] = ref_tok

    qs_encoded = urlencode(filtered)
    target_url = f"{UPSTREAM_BASE}{spec['upstream']}" + (f"?{qs_encoded}" if qs_encoded else "")

    try:
        client = _HTTP_CLIENT or httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=6.0), follow_redirects=False)
        up = await client.get(target_url, headers=upstream_headers)
        if _HTTP_CLIENT is None:
            await client.aclose()
    except Exception:
        return JSONResponse({"s": "error", "message": "upstream_unreachable"}, status_code=502, headers=cors_headers)

    body = up.content
    if len(body) > MAX_BODY_BYTES:
        return JSONResponse({"s": "error", "code": -999, "message": "upstream_response_too_large", "limit": MAX_BODY_BYTES}, status_code=502, headers={**cors_headers, "X-Relay-Truncated": "1"})
    ctype = up.headers.get("content-type", "application/json; charset=utf-8")
    out_headers = dict(cors_headers)
    out_headers["Content-Type"] = ctype
    out_headers["X-Relay-Upstream-Bytes"] = str(len(body))
    out_headers["X-Relay-Truncated"] = "0"
    return Response(content=body, status_code=up.status_code, headers=out_headers)
