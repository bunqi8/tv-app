import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const HELPER = path.join(REPO_ROOT, 'scripts', 'git_credential_env.py');

function runHelper(host, envOverrides = {}, cwd = REPO_ROOT) {
    return execFileSync('python3', [HELPER, 'get'], {
        cwd,
        input: `protocol=https\nhost=${host}\n\n`,
        encoding: 'utf8',
        env: { ...process.env, HOME: '/nonexistent_home_for_test', ...envOverrides }
    });
}

test('git_credential_env reads GITHUB_TOKEN & HF_TOKEN from .env and strips quotes', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-tok-test-'));
    try {
        const subDir = path.join(tmpDir, 'nested', 'repo');
        fs.mkdirSync(subDir, { recursive: true });
        fs.writeFileSync(path.join(tmpDir, '.env'), 'GITHUB_TOKEN="tok_gh_quoted_123"\nHF_TOKEN=\'tok_hf_quoted_456\'\n');

        const ghOut = runHelper('github.com', {}, subDir);
        assert.equal(ghOut, 'username=x-access-token\npassword=tok_gh_quoted_123\n');

        const hfOut = runHelper('huggingface.co', {}, subDir);
        assert.equal(hfOut, 'username=bunqi8\npassword=tok_hf_quoted_456\n');

        // Unrelated host receives nothing
        assert.equal(runHelper('example.com', {}, subDir), '');
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('git_credential_env ignores placeholder values cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-tok-ph-'));
    try {
        fs.writeFileSync(path.join(tmpDir, '.env'), 'GITHUB_TOKEN=your_github_pat_here\nHF_TOKEN=example_tok\n');
        assert.equal(runHelper('github.com', {}, tmpDir), '');
        assert.equal(runHelper('huggingface.co', {}, tmpDir), '');
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
