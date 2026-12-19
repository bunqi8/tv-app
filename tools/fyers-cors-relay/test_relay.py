import os
import sys
import types
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    import fastapi  # noqa: F401
    import httpx  # noqa: F401
except ModuleNotFoundError:
    httpx_stub = types.ModuleType("httpx")
    httpx_stub.AsyncClient = object
    httpx_stub.Timeout = lambda *a, **kw: None
    httpx_stub.Limits = lambda *a, **kw: None
    sys.modules["httpx"] = httpx_stub

    fa_stub = types.ModuleType("fastapi")
    class _FastAPI:
        def __init__(self, **kw): pass
        def on_event(self, *a): return lambda fn: fn
        def get(self, *a, **kw): return lambda fn: fn
        def api_route(self, *a, **kw): return lambda fn: fn
    fa_stub.FastAPI = _FastAPI
    fa_stub.Request = object
    fa_stub.Response = object
    sys.modules["fastapi"] = fa_stub
    far_stub = types.ModuleType("fastapi.responses")
    far_stub.JSONResponse = object
    sys.modules["fastapi.responses"] = far_stub

import app as relay  # noqa: E402


class TestFyersCorsRelaySecurity(unittest.TestCase):
    def test_origin_allowlist(self):
        self.assertTrue(relay.is_allowed_origin("https://bunqi8.github.io"))
        self.assertTrue(relay.is_allowed_origin("https://bunqi8-tv-app.hf.space"))
        self.assertTrue(relay.is_allowed_origin("https://bunqi8-tv-app.static.hf.space"))
        self.assertTrue(relay.is_allowed_origin("https://bunqi8-tv-app-feat-unified-order-ui.static.hf.space"))
        self.assertTrue(relay.is_allowed_origin("http://localhost:8080"))
        self.assertTrue(relay.is_allowed_origin("http://127.0.0.1:3000"))

        self.assertFalse(relay.is_allowed_origin(""))
        self.assertFalse(relay.is_allowed_origin(None))
        self.assertFalse(relay.is_allowed_origin("https://evil.com"))
        self.assertFalse(relay.is_allowed_origin("https://bunqi8.github.io.evil.com"))
        self.assertFalse(relay.is_allowed_origin("https://other-user-tv-app.static.hf.space"))

    def test_jwt_and_param_filtering(self):
        valid_jwt = ".".join(["dummyHdr123456", "dummyPayload789", "dummySig0123456"])
        self.assertTrue(relay.is_likely_jwt(valid_jwt))
        self.assertFalse(relay.is_likely_jwt("short"))
        self.assertFalse(relay.is_likely_jwt("bad jwt with spaces.part.sig"))
        self.assertFalse(relay.is_likely_jwt("no_dots_token_12345678901234567890"))

        spec = relay.ROUTE_TABLE["/history"]
        filtered = relay.filter_query_params(
            [("symbol", "NSE:NIFTY50-INDEX"), ("resolution", "1D"), ("from", "1"), ("to", "2"), ("token_id", "tid1"), ("evil_ssrf", "http://example.invalid/meta")],
            spec["params"],
            spec["require_params"],
        )
        self.assertIsNotNone(filtered)
        keys = [k for k, _ in filtered]
        self.assertNotIn("evil_ssrf", keys)
        self.assertIn("token_id", keys)

        missing = relay.filter_query_params([("symbol", "NSE:NIFTY50-INDEX")], spec["params"], spec["require_params"])
        self.assertIsNone(missing)

    def test_rate_limit_bounded(self):
        relay._RATE_BUCKETS.clear()
        for _ in range(relay.RATE_MAX_REQ):
            self.assertTrue(relay.allow_rate("127.0.0.2", now=100.0))
        self.assertFalse(relay.allow_rate("127.0.0.2", now=100.5))
        self.assertTrue(relay.allow_rate("127.0.0.2", now=111.0))


if __name__ == "__main__":
    unittest.main()
