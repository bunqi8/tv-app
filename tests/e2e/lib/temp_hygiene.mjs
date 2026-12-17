/**
 * Self-cleaning OS temp profile manager for E2E runs.
 * Ensures Chromium/Brave profiles always live under os.tmpdir() and are removed
 * after each run (or pruned if an earlier run crashed), never bloating ~/.gemini scratch/.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const TEMP_PREFIX = 'tv-e2e-prof-';

export function createEphemeralTempDir(baseDir = os.tmpdir(), prefix = TEMP_PREFIX) {
  const root = path.resolve(baseDir || os.tmpdir());
  fs.mkdirSync(root, { recursive: true });
  return fs.mkdtempSync(path.join(root, prefix));
}

export function removeDirSafe(dirPath) {
  if (!dirPath) return false;
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

export function pruneStaleTmpDirs(baseDir = os.tmpdir(), { maxAgeMs = 6 * 3600 * 1000, prefix = TEMP_PREFIX, nowMs = Date.now() } = {}) {
  const removed = [];
  let entries = [];
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return removed;
  }
  for (const ent of entries) {
    if (!ent.isDirectory() || !ent.name.startsWith(prefix)) continue;
    const full = path.join(baseDir, ent.name);
    try {
      const st = fs.statSync(full);
      if ((nowMs - st.mtimeMs) >= maxAgeMs) {
        fs.rmSync(full, { recursive: true, force: true });
        removed.push(full);
      }
    } catch {
      // ignore concurrent removal
    }
  }
  return removed;
}
