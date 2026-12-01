import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { argvForCommander } from '../src/argv-for-commander.js';

const cliRoot = fileURLToPath(new URL('..', import.meta.url));
const monorepoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const miniRepo = join(
  monorepoRoot,
  'packages/source-graphify/test/fixtures/mini-repo',
);

async function runCli(
  args: string[],
  env: Record<string, string | undefined>,
): Promise<{ code: number; stdout: string; stderr: string; command: string }> {
  const { spawn } = await import('node:child_process');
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
    const dataDir = mkdtempSync(join(tmpdir(), 'corelive-phase2-'));
    try {
      const index = await runCli(['index', miniRepo], {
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
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 120_000);

  it('prints human-readable Spanish output by default', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'corelive-phase2-human-'));
    try {
      const index = await runCli(['index', miniRepo], {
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
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 120_000);

  it('keeps --json contract without sourceEvidence field', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'corelive-phase2-json-'));
    try {
      const index = await runCli(['index', miniRepo], {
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
          miniRepo,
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
      rmSync(dataDir, { recursive: true, force: true });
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
