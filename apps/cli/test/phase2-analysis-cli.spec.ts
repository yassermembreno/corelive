import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import { argvForCommander } from '../src/argv-for-commander.js';

const cliRoot = fileURLToPath(new URL('..', import.meta.url));
const monorepoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const fixtureMiniRepo = join(
  monorepoRoot,
  'packages/source-graphify/test/fixtures/mini-repo',
);

async function git(cwd: string, args: string[]): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn('git', args, {
      cwd,
      stdio: 'ignore',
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
      if (code === 0) resolvePromise();
      else reject(new Error(`git failed: ${args.join(' ')}`));
    });
  });
}

/**
 * Graphify extract writes `.corelive-graphify-*` beside the indexed root.
 * Indexing the in-tree fixture can flip monorepo fingerprints/dirty flags.
 * Isolate like phase1-real-e2e: copy + private git repo.
 */
async function prepareIsolatedMiniRepo(): Promise<{
  root: string;
  dataDir: string;
  repoDir: string;
}> {
  const root = mkdtempSync(join(tmpdir(), 'corelive-phase2-'));
  const dataDir = join(root, 'data');
  const repoDir = join(root, 'repo');
  mkdirSync(dataDir, { recursive: true });
  cpSync(fixtureMiniRepo, repoDir, { recursive: true });
  await git(repoDir, ['init']);
  await git(repoDir, ['add', '.']);
  await git(repoDir, ['commit', '-m', 'init']);
  return { root, dataDir, repoDir };
}

async function runCli(
  args: string[],
  env: Record<string, string | undefined>,
): Promise<{ code: number; stdout: string; stderr: string; command: string }> {
  const command = `cli.ts ${args.join(' ')}`;
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', join(cliRoot, 'src/cli.ts'), ...args],
      {
        cwd: cliRoot,
        env: { ...process.env, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => {
      stdout += c.toString('utf8');
    });
    child.stderr.on('data', (c: Buffer) => {
      stderr += c.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code: code ?? 1, stdout, stderr, command });
    });
  });
}

function expectExitZero(result: {
  code: number;
  stdout: string;
  stderr: string;
  command: string;
}): void {
  if (result.code !== 0) {
    throw new Error(
      [
        `CLI exited ${result.code} for: ${result.command}`,
        `--- stdout ---`,
        result.stdout || '(empty)',
        `--- stderr ---`,
        result.stderr || '(empty)',
      ].join('\n'),
    );
  }
}

describe('phase2 analysis CLI', () => {
  it('indexes mini-repo and explains/impacts with --no-model --json', async () => {
    const { root, dataDir, repoDir } = await prepareIsolatedMiniRepo();
    try {
      const index = await runCli(['index', repoDir], {
        CORELIVE_DATA_DIR: dataDir,
      });
      expectExitZero(index);

      const explain = await runCli(
        ['explain', '.reserve()', '--no-model', '--json'],
        { CORELIVE_DATA_DIR: dataDir },
      );
      expectExitZero(explain);
      const explainReport = JSON.parse(explain.stdout);
      expect(explainReport.operation).toBe('explain');
      expect(explainReport.observed.node.name).toBe('.reserve()');
      expect(explainReport.observed.rationale).toBeNull();
      expect(explainReport.inferred).toBeNull();
      expect(explainReport.derived.explain.callers.length).toBeGreaterThan(0);

      const impact = await runCli(
        ['analyze', 'impact', '.reserve()', '--no-model', '--json', '--depth', '3'],
        { CORELIVE_DATA_DIR: dataDir },
      );
      expectExitZero(impact);
      const impactReport = JSON.parse(impact.stdout);
      expect(impactReport.operation).toBe('impact');
      expect(impactReport.derived.impact.structuralConsumers.length).toBeGreaterThan(
        0,
      );
      expect(
        impactReport.limitations.some(
          (l: { code: string }) => l.code === 'CONTAINS_EXCLUDED',
        ),
      ).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  it('prints human-readable Spanish output by default', async () => {
    const { root, dataDir, repoDir } = await prepareIsolatedMiniRepo();
    try {
      const index = await runCli(['index', repoDir], {
        CORELIVE_DATA_DIR: dataDir,
      });
      expectExitZero(index);

      const impact = await runCli(
        ['analyze', 'impact', '.reserve()', '--no-model', '--depth', '3'],
        { CORELIVE_DATA_DIR: dataDir },
      );
      expectExitZero(impact);
      expect(impact.stdout).toContain('Análisis de impacto:');
      expect(impact.stdout).toContain('Ubicación:');
      expect(impact.stdout).toContain('Limitaciones:');
      expect(impact.stdout).not.toMatch(/Operation: impact/);
      expect(() => JSON.parse(impact.stdout)).toThrow();

      const explain = await runCli(['explain', '.reserve()', '--no-model'], {
        CORELIVE_DATA_DIR: dataDir,
      });
      expectExitZero(explain);
      expect(explain.stdout).toContain('Explicación:');
      expect(explain.stdout).toContain('--repo');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  it('keeps --json contract without sourceEvidence field', async () => {
    const { root, dataDir, repoDir } = await prepareIsolatedMiniRepo();
    try {
      const index = await runCli(['index', repoDir], {
        CORELIVE_DATA_DIR: dataDir,
      });
      expectExitZero(index);

      const explain = await runCli(
        [
          'explain',
          '.reserve()',
          '--no-model',
          '--json',
          '--repo',
          repoDir,
        ],
        { CORELIVE_DATA_DIR: dataDir },
      );
      expectExitZero(explain);
      const report = JSON.parse(explain.stdout);
      expect(report.operation).toBe('explain');
      expect(report).not.toHaveProperty('sourceEvidence');
      expect(report.observed).toBeTruthy();
      expect(report.derived).toBeTruthy();
      expect(Array.isArray(report.limitations)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  it('strips pnpm -- before analysis flags', () => {
    const argv = argvForCommander([
      'node',
      'cli.ts',
      '--',
      'explain',
      'x',
      '--no-model',
      '--json',
    ]);
    expect(argv).toEqual([
      'node',
      'cli.ts',
      'explain',
      'x',
      '--no-model',
      '--json',
    ]);
  });
});
