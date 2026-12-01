import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import { gitStdout } from '../src/source-identity/git-stdout.js';

async function git(cwd: string, args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn('git', args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'CoreLive',
        GIT_AUTHOR_EMAIL: 'test@corelive.local',
        GIT_COMMITTER_NAME: 'CoreLive',
        GIT_COMMITTER_EMAIL: 'test@corelive.local',
      },
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`git ${args.join(' ')} failed: ${code}`));
    });
  });
}

describe('gitStdout', () => {
  it('returns stdout on success', async () => {
    const root = await mkdtemp(join(tmpdir(), 'corelive-git-stdout-'));

    try {
      await git(root, ['init']);
      await writeFile(join(root, 'a.ts'), 'export const a = 1;\n');
      await git(root, ['add', '.']);
      await git(root, ['commit', '-m', 'init']);
      const sha = await gitStdout(root, ['rev-parse', 'HEAD']);
      expect(sha.trim()).toMatch(/^[0-9a-f]{40}$/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects when git exits non-zero', async () => {
    const root = await mkdtemp(join(tmpdir(), 'corelive-git-stdout-'));

    try {
      await git(root, ['init']);
      await expect(gitStdout(root, ['remote', 'get-url', 'origin'])).rejects.toThrow(
        /failed \(2\)/,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});