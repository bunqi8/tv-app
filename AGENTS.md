# Repository Engineering, Security & Fast-Testing Invariants

These rules apply automatically inside this repository and every Git worktree branched from it:

## 1. Zero-Credential Security & Dual-Remote Sync
- **Zero Secrets in Git**: Never commit passwords, tokens (`ghp_`, `github_pat_`, `hf_`, JWTs), real account IDs, or private IPs. Keep runtime tokens in gitignored `.env` (`chmod 600`) at repo or workspace root (`scripts/git_credential_env.py` + `scripts/deploy_hf_fallback.py` load them automatically).
- **Pre-Commit / Pre-Push Gates**: Always run `python3 scripts/secret_guard.py --staged` and `python3 scripts/perf_guard.py --staged` before committing; keep GitHub and Hugging Face Static Spaces synced cleanly via `pre-push` (worktree-safe).

## 2. Modular Architecture & Size Ceilings (Code & Tests)
- Keep **new** `.js` modules under `public/` and **test files** under `tests/` (`*.js`, `*.mjs`, `*.py`) concise and single-purpose: **target <= 400 lines**, **hard ceiling 800 lines** (enforced mechanically by `scripts/perf_guard.py`).
- Place new features under `public/features/<domain>/` (`state.js`, `math.js`, `api.js`, `ui_*.js`, plus a thin orchestrator loaded post-chart via `window.TVOnChartReady` + `window.TVLazyLoadFeature`).
- **Strangler-Fig Rule (`> 800` lines)**: Never add `>= 60` lines or new UI/math concerns onto existing monoliths (`trade_ui.js`, `hover_price_scale.js`, `broker_panel.js`, `paper_accounts.js`, `bar_replay.js`, etc.); extract into `public/features/<domain>/<part>.js` and reuse shared helpers (`features/order_ui_kit.js`).

## 3. Pure Logic & Modular Fast-First Test Pyramid
- Keep pure math/state free of DOM globals under `tests/<domain>.test.mjs` so `node --test tests/*.test.mjs` finishes in **< 1s**.
- Write browser E2E checks as focused specs under `tests/e2e/specs/<domain>.spec.mjs` and run via `node tests/e2e/run.mjs --only=<suite|case> [--offline]` (offline mode stubs slow GitHub/HF/broker network calls by default). Never create monolithic single-file E2E scripts or burn repeated full multi-minute runs for one bug.
- **Shared Browser & Mandatory Post-Test Cleanup**: Reuse Playwright + Chromium from `<workspace>/.tools/playwright/` (outside git repos) rather than re-installing in `/tmp` or repos. Never store Chromium/Brave `--user-data-dir` profiles or copied `public/` `site_*` folders in `.tools/`, git repos, or `scratch/`. Put ephemeral profiles strictly in OS `/tmp/` (`temp_hygiene.mjs`) with guaranteed cleanup on exit (`finally` + signals), remove one-off diagnostic scripts/screenshots after verification, and prune orphaned `/tmp/tv-e2e-prof-*` dirs.

## 4. Worktree -> `dev` Explicit Integration & Conflict Fallback
- Always branch new feature worktrees from `dev` (`New Worktree` -> `dev`).
- **`dev` never auto-pulls on `feat/*` push**: work freely in isolated branches/worktrees; integrate only when ready by clicking **`Sync → dev`** in `Deploy & Status`, running `git sync-dev` (also syncs HF Space), or dispatching `.github/workflows/integrate-dev.yml` (`workflow_dispatch`, FIFO queue).
- On any conflict or failed check, integration aborts cleanly (`git merge --abort`, never corrupting `dev`), logs exact files, and resolves via isolated manual fallback: `python3 scripts/sync_dev.py --branch <feat> --manual-worktree /tmp/resolve-dev` (`rerere.enabled=true`).

## 5. Cross-Tab Storage IPC & O(1) Long-Session Memory Invariant
- **No Chatty or Unchanged `localStorage` Writes (`Tag 14` PartitionAlloc Protection)**: Every `localStorage.setItem` on a shared origin (`bunqi8.github.io`) broadcasts Chromium Mojo `StorageEvent` strings into **every** open sibling tab (`App-Specific Tag 14` PartitionAlloc RSS, invisible to V8 `performance.memory`). Never call `localStorage.setItem` directly on ticks, `< 10s` timers, per-frame renders, or error interceptors; use IndexedDB, debounced flushes (`>= 5–10s` + `pagehide`), `document.hidden` pauses, and `flight_recorder.js`'s equality deduplicator.
- **Bounded O(1) Runtime & Clean Teardown**: Cap all live quote/bar caches (`<= 150` / `<= 24` / `<= 8`), release Bar Replay snapshots on `exitReplay()`, reuse buffers/Sets in `_drawSources` canvas hooks (zero per-frame `.slice().sort()` or `new Set()`), default programmatic shapes to `{ disableUndo: true }`, and unsubscribe all study events + intervals in `destroy()`.
- **Verify Both `Tag 14` & `LS IPC`**: Check `Cross-Tab IPC` / `LS IPC` in `RAM Breakdown` and keep `tests/long_session_memory_guards.test.mjs` passing.
