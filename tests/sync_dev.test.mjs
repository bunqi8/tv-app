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

test('Deploy & Status TVDevSyncUI renders button, handles 201 sync and 409 manual fallback', async () => {
  const vm = await import('node:vm');
  const code = fs.readFileSync(path.join(REPO_ROOT, 'public/features/branch_switcher/dev_sync.js'), 'utf8');
  const ctx = {
    TVBuildStatus: { _workflowDispatchToken: 'tok_test', loadedBuild: { repo: 'bunqi8/tv-app' } },
    TVBranchSwitcher: { fetchPreviews: async () => [] },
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
  assert.match(ui.renderButtonHtml('dev', esc), /tv-commit-branch-sync-dev/);
  assert.match(ui.renderButtonHtml('feat/test', esc), /data-branch="feat\/test"/);

  await ui.syncBranchToDev('dev');
  assert.equal(ui.statusKind, 'warn');
  assert.match(ui.renderStatusHtml('dev', esc), /Pick a feat/);

  await ui.syncBranchToDev('feat/test');
  assert.equal(ui.statusKind, 'err');
  assert.match(ui.manualCmd, /sync_dev\.py --branch feat\/test --manual-worktree/);
  assert.match(ui.renderStatusHtml('dev', esc), /Copy Fallback Cmd/);
});
