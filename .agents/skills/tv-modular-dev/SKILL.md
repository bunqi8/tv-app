---
name: tv-modular-dev
description: >-
  Guides modular feature authoring, incremental refactoring of oversized JS
  files, and fast unit + targeted E2E testing in tv-app and tv_frontend. Use
  whenever creating a new feature, adding >60 lines to an existing >800-line
  module, or setting up/optimizing Playwright/CDP verification.
---

# TV Modular Feature & Fast-Verification Workflow

Follow this procedure when building or modifying features in `tv-app/public/` or `tv_frontend/public/`:

## 1. Module Layout Under `public/features/<domain>/`
Because `scripts/generate_asset_manifest.py` walks subdirectories and `app_loader.js` caches every `.js` path by SHA-256 in IndexedDB, split features cleanly without touching `index.html` or `app_loader.js`:
- **Pure logic (`math.js` / `state.js`)**: Zero `window`/`document` dependencies; exports via UMD or `globalThis` namespace (`(function(g){ ... })(typeof window !== 'undefined' ? window : globalThis)`) so `node --test` imports it directly in `< 200ms`.
- **View/UI controllers (`toolbar_ui.js`, `popover_ui.js`, `modal_ui.js`)**: Consume shared UI primitives (`features/order_ui_kit.js`, shared CSS/tokens); target `<= 400` lines per file.
- **Orchestrator/loader (`public/features/<domain>.js` or `<domain>/index.js`)**: Thin bootstrapper that preserves the existing `TVLazyLoadFeature('features/...')` entry point in `main.js` and loads sub-modules via sequential/parallel `window.TVLazyLoadFeature(...)` calls.

## 2. Shared Primitives Before New Boilerplate
Before writing custom modal HTML, popover positioning, toast formatting, theme listeners, or IndexedDB/localStorage wrappers, check `public/features/order_ui_kit.js`, `public/features/tv_chart_bridge.js` (`window.TVChartBridge` for TradingView internal chart/pane/crosshair/redraw access), and sibling shared utilities instead of searching minified `chart_engine` bundles.

## 3. Refactoring Existing Monoliths (Strangler-Fig)
When tasked with modifying an oversized file (`trade_ui.js`, `hover_price_scale.js`, `broker_panel.js`, `paper_accounts.js`, `bar_replay.js`, etc.):
1. **Locate via `research` subagent or `grep -n` (no sweep-reads)**: For bugs spanning 3+ files or minified bundles, delegate initial tracing to `research`; read only the target function (`<= 120` lines).
2. **Extract seams first (`boot.js` pattern)**: Move self-contained popovers, calculations, CSS, or persistence into `public/features/<domain>/<subpart>.js` wired via `<domain>/boot.js` *before* writing >30 lines into a monolith.

## 4. Fast Verification Pyramid & Modular E2E Layout (Cut Debug Time & Tokens by ~80%)
Never create giant monolithic E2E scripts; keep every test file (`tests/**/*.test.mjs`, `tests/e2e/specs/*.spec.mjs`) `<= 400` lines (hard ceiling `800` lines enforced by `scripts/perf_guard.py`):
1. **Syntax (< 1s)**: `node --check <changed_files>`
2. **Pure unit tests (< 1s)**: Iterate on the single relevant file (`node --test tests/<domain>.test.mjs`) instead of booting slow monolith VM suites on every edit.
3. **Targeted headless Playwright/CDP check (10–25s)**: Run `node tests/e2e/run.mjs --only=<suite|suite:case>` (auto-discovers `<workspace>/.tools/playwright/` with Chromium, runs in `--offline` mode by default, blocking external GitHub/HF/broker network calls and serving `./public` + mock fixtures locally).
4. **Full E2E + Guards (1× before commit)**: Run `node tests/e2e/run.mjs` (or CI Playwright gate), followed by `python3 scripts/secret_guard.py --staged` and `python3 scripts/perf_guard.py --staged`.
5. **Storage Hygiene (Mandatory Post-Test Self-Cleanup)**: Never create `--user-data-dir` profiles or copied `public/` `site_*` directories inside `.tools/`, git repos, or `scratch/`. Put ephemeral profiles strictly under OS `/tmp/`, remove them in `finally` / signal handlers (auto-pruned >6h on startup), delete temporary screenshots/logs/ad-hoc `scratch/` harnesses once done, and confirm no leftover browser processes or temp bloat remain before committing.

## 5. Multi-Worktree -> `dev` Explicit Integration & Conflict Fallback (`tv-app`)
1. Branch new worktrees from `dev` (`git worktree add <dir> -b feat/<name> dev`).
2. `dev` **never auto-pulls** on `feat/*` pushes; when ready to test combined features in `dev`, run `git sync-dev --branch feat/<name>` (syncs GitHub + HF Space), click `Deploy & Status` -> `Sync → dev`, or dispatch `integrate-dev.yml` (`workflow_dispatch`).
3. On merge conflict (exit `3` / `[dev-sync] Conflict` issue), `dev` is left untouched — run `python3 scripts/sync_dev.py --branch feat/<name> --manual-worktree /tmp/resolve-dev`, resolve markers, verify (`secret_guard`, `perf_guard`, `node --test`), commit, and `git push origin dev`.

## 6. Long-Session Memory & Storage IPC Checklist (Before Finishing Any Feature)
When modifying Storage, Ticks, Studies, Replay, or Canvas rendering:
1. **Storage IPC Check**: Are any new `localStorage.setItem` calls triggered by ticks, WebSockets, HTTP failures, or `< 15s` timers? If yes -> move to IndexedDB, debounce `>= 10s` + `pagehide` flush, and guard equality.
2. **O(1) Bounds Check**: Does every `Map` / `Set` / array pushed on ticks, bars, or symbols have an explicit max size / LRU eviction and cleanup in `destroy()` / `exitReplay()` / `unsubscribeBars()`?
3. **Zero Per-Frame Allocation Check**: Inside `pw._drawSources` / `paneViews` / `renderDrawings`, verify no `new Set()`, `.slice().sort()`, `<canvas>` creation, or `document.hidden` redraw churn runs every frame.
4. **Regression Guard**: Add a source/behavior assertion in `tests/long_session_memory_guards.test.mjs` and run `node --test tests/long_session_memory_guards.test.mjs tests/memory_diagnostics.test.mjs`.
