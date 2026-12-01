import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  hashSourceContent,
  isPathInsideRoot,
  resolveSafeRepoPath,
} from '../src/tools/source-evidence-tool.js';

describe('source evidence helpers', () => {
  it('hashes source content deterministically', () => {
    expect(hashSourceContent('alpha')).toHaveLength(64);
    expect(hashSourceContent('alpha')).toBe(hashSourceContent('alpha'));
    expect(hashSourceContent('beta')).not.toBe(hashSourceContent('alpha'));
  });

  it('checks whether resolved paths stay inside repository root', () => {
    const root = mkdtempSync(join(tmpdir(), 'corelive-root-'));
    try {
      mkdirSync(join(root, 'src'), { recursive: true });
      const inside = join(root, 'src', 'ok.ts');
      writeFileSync(inside, 'ok\n');
      expect(isPathInsideRoot(root, inside)).toBe(true);
      expect(isPathInsideRoot(root, root)).toBe(true);
      expect(isPathInsideRoot(root, join(root, '..', 'outside.ts'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects unsafe paths and resolves safe repository paths', () => {
    const root = mkdtempSync(join(tmpdir(), 'corelive-safe-path-'));
    try {
      mkdirSync(join(root, 'src'), { recursive: true });
      writeFileSync(join(root, 'src', 'ok.ts'), 'ok\n');

      expect(resolveSafeRepoPath(root, '../escape.ts')).toBeNull();
      expect(resolveSafeRepoPath(root, 'src/\0evil.ts')).toBeNull();
      expect(resolveSafeRepoPath(root, '/etc/passwd')).toBeNull();
      expect(resolveSafeRepoPath(root, 'src/ok.ts')).toContain('src');
      expect(resolveSafeRepoPath(root, 'src//ok.ts')).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});