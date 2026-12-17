/**
 * CLI parser & case filter for modular E2E runner.
 * Keeps target filtering (`--only=...`) and fast offline mode ergonomic and zero-dep.
 */

export function parseArgs(argv = []) {
  const opts = {
    only: [],
    list: false,
    dryRun: false,
    offline: true,
    headful: false,
    bail: false,
    json: false,
    timeoutMs: 25000,
    port: 0,
    cdpUrl: process.env.CDP_URL || '',
    publicDir: '',
    frontendDir: '',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i] || '');
    if (arg === '--list') opts.list = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--offline') opts.offline = true;
    else if (arg === '--online') opts.offline = false;
    else if (arg === '--headful') opts.headful = true;
    else if (arg === '--bail') opts.bail = true;
    else if (arg === '--json') opts.json = true;
    else if (arg.startsWith('--only=')) {
      const parts = arg.slice(7).split(',').map((s) => s.trim()).filter(Boolean);
      opts.only.push(...parts);
    } else if (arg === '--only' && argv[i + 1]) {
      const parts = String(argv[++i]).split(',').map((s) => s.trim()).filter(Boolean);
      opts.only.push(...parts);
    } else if (arg.startsWith('--timeout=')) {
      const n = Number(arg.slice(10));
      if (Number.isFinite(n) && n > 0) opts.timeoutMs = Math.round(n);
    } else if (arg.startsWith('--port=')) {
      const n = Number(arg.slice(7));
      if (Number.isFinite(n) && n >= 0) opts.port = Math.round(n);
    } else if (arg.startsWith('--cdp=')) {
      opts.cdpUrl = arg.slice(6).trim();
    } else if (arg.startsWith('--public-dir=')) {
      opts.publicDir = arg.slice(13).trim();
    } else if (arg.startsWith('--frontend-dir=')) {
      opts.frontendDir = arg.slice(15).trim();
    }
  }
  return opts;
}

/**
 * Matches `--only` filters cleanly against `<suite>`, `<suite>:<case>`, or case substring.
 */
export function matchesFilter(suiteName, caseName, onlyList = []) {
  if (!Array.isArray(onlyList) || onlyList.length === 0) return true;
  const s = String(suiteName || '').toLowerCase();
  const c = String(caseName || '').toLowerCase();
  const full = `${s}:${c}`;
  return onlyList.some((raw) => {
    const f = String(raw || '').trim().toLowerCase();
    if (!f) return false;
    if (f.includes(':')) {
      return full === f || full.includes(f);
    }
    return s === f || c === f || s.includes(f) || c.includes(f);
  });
}
