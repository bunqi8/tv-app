import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SYNC_SCRIPT = path.join(REPO_ROOT, 'scripts', 'sync_dev.py');

test('sync_dev pure helpers validate branches, parse UU/AA conflicts, and build fallback steps', () => {
  const out = execFileSync(
    'python3',
    [
      '-c',
      'import sys, json; sys.path.insert(0, "scripts"); import sync_dev as s; ' +
      'print(json.dumps(dict(' +
      '  v_feat=s.is_valid_source_branch("feat/x"),' +
      '  v_main=s.is_valid_source_branch("main"),' +
      '  v_dev=s.is_valid_source_branch("dev"),' +
      '  conflicts=s.extract_conflict_files("UU public/a.js\\nM  public/b.js\\nAA public/c.js"),' +
      '  steps=s.build_manual_fallback_steps("feat/x", ["public/a.js"], "/tmp/res-x")' +
      ')))',
    ],
    { cwd: REPO_ROOT, encoding: 'utf8' }
  );
  const res = JSON.parse(out);
  assert.equal(res.v_feat, true);
  assert.equal(res.v_main, false);
  assert.equal(res.v_dev, false);
  assert.deepEqual(res.conflicts, ['public/a.js', 'public/c.js']);
  assert.match(res.steps[0], /git worktree add \/tmp\/res-x dev/);
  assert.match(res.steps[2], /public\/a\.js/);
});

test('sync_dev merges clean branch into dev and aborts cleanly on real conflict (exit 3)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-sync-dev-'));
  const bare = path.join(tmp, 'origin.git');
  const work = path.join(tmp, 'work');
  const cleanEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_PREFIX']) {
    delete cleanEnv[k];
  }
  const env = cleanEnv;
  const git = (args, cwd = work) => execFileSync('git', args, { cwd, env, encoding: 'utf8' });

  try {
    execFileSync('git', ['init', '--bare', bare], { env });
    execFileSync('git', ['clone', bare, work], { env });
    git(['checkout', '-b', 'dev']);
    fs.writeFileSync(path.join(work, 'shared.txt'), 'base line\n');
    git(['add', 'shared.txt']);
    git(['commit', '-m', 'base']);
    git(['push', '-u', 'origin', 'dev']);

    // 1. Clean feature branch
    git(['checkout', '-b', 'feat/clean', 'dev']);
    fs.writeFileSync(path.join(work, 'feature.txt'), 'clean addition\n');
    git(['add', 'feature.txt']);
    git(['commit', '-m', 'feat clean']);
    git(['push', '-u', 'origin', 'feat/clean']);

    // 2. Conflicting feature branch on same line
    git(['checkout', '-b', 'feat/conflict', 'dev']);
    fs.writeFileSync(path.join(work, 'shared.txt'), 'conflict side B\n');
    git(['add', 'shared.txt']);
    git(['commit', '-m', 'conflict B']);
    git(['push', '-u', 'origin', 'feat/conflict']);

    // Advance dev with side A
    git(['checkout', 'dev']);
    fs.writeFileSync(path.join(work, 'shared.txt'), 'dev side A\n');
    git(['add', 'shared.txt']);
    git(['commit', '-m', 'dev side A']);
    git(['push', 'origin', 'dev']);

    // Merge clean branch via sync_dev.py
    const okRun = spawnSync('python3', [SYNC_SCRIPT, '--repo', work, '--branch', 'feat/clean', '--skip-verify', '--json'], { env, encoding: 'utf8' });
    assert.equal(okRun.status, 0, okRun.stderr);
    const okJson = JSON.parse(okRun.stdout.trim());
    assert.equal(okJson.status, 'SYNCED');

    // Second run should be idempotent UP_TO_DATE
    const upRun = spawnSync('python3', [SYNC_SCRIPT, '--repo', work, '--branch', 'feat/clean', '--skip-verify', '--json'], { env, encoding: 'utf8' });
    assert.equal(upRun.status, 0);
    assert.equal(JSON.parse(upRun.stdout.trim()).status, 'UP_TO_DATE');

    // Conflicting branch must exit 3, report shared.txt, and leave zero broken state
    const badRun = spawnSync('python3', [SYNC_SCRIPT, '--repo', work, '--branch', 'feat/conflict', '--skip-verify', '--json'], { env, encoding: 'utf8' });
    assert.equal(badRun.status, 3);
    const badJson = JSON.parse(badRun.stdout.trim());
    assert.equal(badJson.status, 'CONFLICT');
    assert.deepEqual(badJson.conflict_files, ['shared.txt']);
    assert.equal(badJson.manual_fallback.length >= 4, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Deploy & Status TVDevSyncUI renders dedicated dev Sync row and handles 409 fallback', async () => {
  const vm = await import('node:vm');
  const code = fs.readFileSync(path.join(REPO_ROOT, 'public/features/branch_switcher/dev_sync.js'), 'utf8');
  const previews = [
    { branch: 'dev', slug: 'dev', short_sha: '111aaaa' },
    { branch: 'feat/test', slug: 'feat-test', short_sha: '222bbbb' },
  ];
  const ctx = {
    TVBuildStatus: { _workflowDispatchToken: 'tok_test', loadedBuild: { repo: 'bunqi8/tv-app' } },
    TVBranchSwitcher: { previews, fetchPreviews: async () => previews },
    fetch: async () => ({ status: 409, text: async () => 'Merge conflict' }),
    navigator: {},
  };
  ctx.window = ctx;
  vm.runInNewContext(code, ctx);
  const ui = ctx.TVDevSyncUI;
  const esc = (s) => String(s || '');

  assert.equal(ui.isEligibleBranch('feat/test'), true);
  assert.equal(ui.isEligibleBranch('dev'), false);
  assert.equal(ui.isEligibleBranch('main'), false);
  const rowHtml = ui.renderRowHtml('dev', esc, previews);
  assert.match(rowHtml, /tv-dev-sync-sel/);
  assert.match(rowHtml, /data-branch="feat\/test"/);

  await ui.syncBranchToDev('dev');
  assert.equal(ui.statusKind, 'warn');

  await ui.syncBranchToDev('feat/test');
  assert.equal(ui.statusKind, 'err');
  assert.match(ui.manualCmd, /sync_dev\.py --branch feat\/test --manual-worktree/);
  assert.match(ui.renderRowHtml('dev', esc, previews), /Copy Fallback Cmd/);
});

test('Branch mismatch dismissal persists across new frontend/backend commits until unmuted', async () => {
  const vm = await import('node:vm');
  const code = fs.readFileSync(path.join(REPO_ROOT, 'public/features/branch_switcher.js'), 'utf8');
  const store = new Map();
  const ctx = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    location: { search: '', hostname: 'bunqi8.github.io', href: 'https://bunqi8.github.io/' },
    fetch: async () => ({ ok: false, status: 404 }),
    URLSearchParams,
    console,
    Date,
  };
  ctx.window = ctx;
  vm.runInNewContext(code, ctx);
  const bs = ctx.TVBranchSwitcher;

  const mon = { liveDeployedBuild: { short_sha: 'aaa1111' } };
  const be = { branch: 'feat/phase1-alert-hub', short_sha: 'be11111' };
  const mm1 = bs.getMismatchState(mon, 'dev', { short_sha: 'aaa1111' }, be);
  assert.equal(mm1.isMismatch, true);
  assert.equal(mm1.dismissed, false);

  bs.dismissMismatch(mm1.key);
  // Newer commit SHAs on both frontend and backend should remain dismissed
  const mm2 = bs.getMismatchState({ liveDeployedBuild: { short_sha: 'bbb2222' } }, 'dev', { short_sha: 'bbb2222' }, { branch: 'feat/phase1-alert-hub', short_sha: 'be22222' });
  assert.equal(mm2.dismissed, true);

  // Verify popover render helpers run cleanly with zero ReferenceErrors when muted
  const extrasHtml = bs.renderBackendExtrasHtml(be, 'dev', { esc: (s) => String(s || ''), formatAge: () => '1h', formatLocalTime: () => '' });
  assert.match(extrasHtml, /tv-bs-unmute-mm/);
  assert.match(bs.renderSectionHtml('dev', (s) => String(s || '')), /Branch:/);
  assert.match(bs.renderHfControlHtml(mon, (s) => String(s || '')), /tv-hf-vis-det/);

  bs.unmuteMismatch(mm2.key);
  const mm3 = bs.getMismatchState(mon, 'dev', { short_sha: 'ccc3333' }, be);
  assert.equal(mm3.dismissed, false);
  const extrasUnmuted = bs.renderBackendExtrasHtml(be, 'dev', { esc: (s) => String(s || ''), formatAge: () => '1h', formatLocalTime: () => '' });
  assert.doesNotMatch(extrasUnmuted, /tv-bs-unmute-mm/);
});

test('TVDevSyncUI resolves all frontend PAT sources and retries past 403 gist-only PATs', async () => {
  const vm = await import('node:vm');
  const code = fs.readFileSync(path.join(REPO_ROOT, 'public/features/branch_switcher/dev_sync.js'), 'utf8');
  const lsMap = new Map([
    ['tv_master_gist_token', 'enc:v1:encryptedBlobShouldBeSkipped'],
    ['tv_gh_accounts_v1', JSON.stringify([{ token: 'ghp_gist_only_01' }, { token: 'enc:ignored_blob' }])],
    ['tv_script_tokens', JSON.stringify([{ token: 'github_pat_repo_writer_02' }])],
    ['tv_broker_engine_config', JSON.stringify({ githubPat: 'ghp_gist_only_01' })],
  ]);
  const seenAuth = [];
  const ctx = {
    TVBuildStatus: { loadedBuild: { repo: 'bunqi8/tv-app' } }, // _workflowDispatchToken intentionally empty
    MT5API: { _resolveAllGitHubPats: async () => ['ghp_resolved_00'] },
    localStorage: { getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null) },
    fetch: async (_url, opts) => {
      const auth = opts?.headers?.Authorization || '';
      seenAuth.push(auth);
      if (auth === 'Bearer github_pat_repo_writer_02') {
        return { status: 201, json: async () => ({ sha: 'abc1234567' }) };
      }
      return { status: 403, text: async () => 'Resource not accessible by personal access token' };
    },
    navigator: {},
    Set,
  };
  ctx.window = ctx;
  vm.runInNewContext(code, ctx);
  const ui = ctx.TVDevSyncUI;

  await ui.syncBranchToDev('feat/memory-diagnostics');
  assert.deepEqual(seenAuth, [
    'Bearer ghp_resolved_00',
    'Bearer ghp_gist_only_01',
    'Bearer github_pat_repo_writer_02',
  ]);
  assert.equal(ui.statusKind, 'ok');
  assert.match(ui.statusText, /Merged feat\/memory-diagnostics → dev \(abc1234\)/);
  assert.equal(ctx.TVBuildStatus._devSyncToken, 'github_pat_repo_writer_02');

  // Verify clear diagnostic + inline instant PAT prompt + instant override run & vault save
  const store = new Map([
    ['tv_gh_accounts_v1', JSON.stringify([{ token: 'ghp_read_only_1' }])],
  ]);
  let failOnce = true;
  const ctxNoWrite = {
    TVBuildStatus: { loadedBuild: { repo: 'bunqi8/tv-app' } },
    MT5API: {
      encryptVaultSecret: async (s) => `enc:test:${s}`,
      decryptVaultSecret: async (s) => (String(s).startsWith('enc:test:') ? String(s).slice(9) : s),
    },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
    fetch: async (_u, opts) => {
      const auth = opts?.headers?.Authorization || '';
      if (!failOnce && auth === 'Bearer ghp_instant_write_99') {
        return { status: 204 };
      }
      return { status: 403, text: async () => 'Forbidden' };
    },
    Set,
  };
  ctxNoWrite.window = ctxNoWrite;
  vm.runInNewContext(code, ctxNoWrite);
  const ui2 = ctxNoWrite.TVDevSyncUI;
  const esc = (s) => String(s || '');

  await ui2.syncBranchToDev('feat/memory-diagnostics');
  assert.equal(ui2.statusKind, 'warn');
  assert.equal(ui2.needsManualPat, true);
  assert.match(ui2.statusText, /tried 1, HTTP 403/);
  assert.match(ui2.manualCmd, /sync_dev\.py --branch feat\/memory-diagnostics/);

  const rowWithPrompt = ui2.renderRowHtml('dev', esc, [{ branch: 'feat/memory-diagnostics', short_sha: 'b0dcd50' }]);
  assert.match(rowWithPrompt, /tv-dev-sync-pat-input/);
  assert.match(rowWithPrompt, /tv-dev-sync-pat-save/);
  assert.match(rowWithPrompt, /tv-dev-sync-pat-run/);

  // Run one-shot with save=false (should succeed without persisting to localStorage)
  failOnce = false;
  await ui2.syncBranchToDev('feat/memory-diagnostics', null, {
    overrideToken: 'ghp_instant_write_99',
    onlyOverride: true,
    save: false,
  });
  assert.equal(ui2.statusKind, 'ok');
  assert.equal(ui2.needsManualPat, false);
  assert.equal(store.has('tv_dev_sync_pat_enc_v1'), false);

  // Run with save=true -> encrypted save + resolved automatically in fresh instance
  await ui2.syncBranchToDev('feat/memory-diagnostics', null, {
    overrideToken: 'ghp_instant_write_99',
    onlyOverride: true,
    save: true,
  });
  assert.equal(store.get('tv_dev_sync_pat_enc_v1'), 'enc:test:ghp_instant_write_99');

  const ctxReloaded = {
    TVBuildStatus: { loadedBuild: { repo: 'bunqi8/tv-app' } },
    MT5API: ctxNoWrite.MT5API,
    localStorage: ctxNoWrite.localStorage,
    fetch: ctxNoWrite.fetch,
    Set,
  };
  ctxReloaded.window = ctxReloaded;
  vm.runInNewContext(code, ctxReloaded);
  await ctxReloaded.TVDevSyncUI.syncBranchToDev('feat/memory-diagnostics');
  assert.equal(ctxReloaded.TVDevSyncUI.statusKind, 'ok');
});
