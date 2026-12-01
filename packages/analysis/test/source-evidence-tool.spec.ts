import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { computeContentFingerprint } from '@corelive/core-engine';
import { GraphSource, NodeType, type KnowledgeSnapshot } from '@corelive/domain';

import { resolveLimits } from '../src/contracts/limits.js';
import { assembleContext } from '../src/context/context-assembler.js';
import { runAnalysis } from '../src/run-analysis.js';
import { silentAnalysisLogger } from '../src/logging.js';
import { SourceEvidenceTool } from '../src/tools/source-evidence-tool.js';
import {
  InMemoryGraphRepository,
  makeNode,
  makeSnapshot,
} from './helpers/in-memory-repo.js';

async function writeGitRepo(
  files: Record<string, string>,
): Promise<{ root: string; fingerprint: string }> {
  const root = mkdtempSync(join(tmpdir(), 'corelive-src-ev-'));
  const { execFileSync } = await import('node:child_process');
  execFileSync('git', ['init'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], {
    cwd: root,
  });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });

  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: root });

  const fingerprint = await computeContentFingerprint(root);
  return { root, fingerprint };
}

function snapshotFor(
  fingerprint: string,
  filePath: string,
  startLine?: number,
  endLine?: number,
): KnowledgeSnapshot {
  const node = makeNode('n_g', 'gamma', filePath, {
    type: NodeType.FUNCTION,
    location: { filePath, startLine, endLine },
  });
  const snap = makeSnapshot([node], [], 'snap_src');
  return {
    ...snap,
    identity: {
      ...snap.identity,
      contentFingerprint: fingerprint,
    },
    source: GraphSource.GRAPHIFY,
  };
}

describe('SourceEvidenceTool', () => {
  const tool = new SourceEvidenceTool();
  const limits = resolveLimits();

  it('returns verified excerpt when fingerprint and range match', async () => {
    const source = `export function gamma(): boolean {\n  return true;\n}\n`;
    const { root, fingerprint } = await writeGitRepo({
      'src/gamma.ts': source,
    });
    try {
      const snapshot = snapshotFor(fingerprint, 'src/gamma.ts', 1, 3);
      const result = await tool.retrieve({
        snapshot,
        filePath: 'src/gamma.ts',
        startLine: 1,
        endLine: 3,
        repositoryRoot: root,
        limits,
      });
      expect(result.status).toBe('verified');
      expect(result.content).toContain('export function gamma');
      expect(result.startLine).toBe(1);
      expect(result.endLine).toBe(3);
      expect(result.snapshotId).toBe('snap_src');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('returns unavailable on snapshot mismatch', async () => {
    const { root, fingerprint } = await writeGitRepo({
      'src/gamma.ts': 'export function gamma() {}\n',
    });
    try {
      const snapshot = snapshotFor('fp_wrong_not_' + fingerprint, 'src/gamma.ts', 1, 1);
      const result = await tool.retrieve({
        snapshot,
        filePath: 'src/gamma.ts',
        startLine: 1,
        endLine: 1,
        repositoryRoot: root,
        limits,
      });
      expect(result.status).toBe('unavailable');
      expect(result.reason).toMatch(/SNAPSHOT_MISMATCH/);
      expect(result.content).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('returns partial when only startLine is known and file is not JS/TS', async () => {
    const { root, fingerprint } = await writeGitRepo({
      'docs/note.md': 'line1\nline2\nline3\n',
    });
    try {
      const snapshot = snapshotFor(fingerprint, 'docs/note.md', 2, undefined);
      const result = await tool.retrieve({
        snapshot,
        filePath: 'docs/note.md',
        startLine: 2,
        repositoryRoot: root,
        limits,
      });
      expect(result.status).toBe('partial');
      expect(result.content).toBe('line2');
      expect(result.reason).toMatch(/RANGE_PARTIAL/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('uses AST to recover full function body when endLine is missing', async () => {
    const source = [
      'export function gamma(): boolean {',
      '  return true;',
      '}',
      '',
    ].join('\n');
    const { root, fingerprint } = await writeGitRepo({
      'src/gamma.ts': source,
    });
    try {
      const snapshot = snapshotFor(fingerprint, 'src/gamma.ts', 1, undefined);
      const result = await tool.retrieve({
        snapshot,
        filePath: 'src/gamma.ts',
        startLine: 1,
        symbolName: 'gamma',
        nodeType: 'FUNCTION',
        repositoryRoot: root,
        limits,
      });
      expect(result.status).toBe('verified');
      expect(result.resolvedViaAst).toBe(true);
      expect(result.endLine).toBe(3);
      expect(result.content).toContain('export function gamma');
      expect(result.content).toContain('return true');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('returns unavailable when no startLine', async () => {
    const { root, fingerprint } = await writeGitRepo({
      'src/gamma.ts': 'x\n',
    });
    try {
      const snapshot = snapshotFor(fingerprint, 'src/gamma.ts');
      const result = await tool.retrieve({
        snapshot,
        filePath: 'src/gamma.ts',
        repositoryRoot: root,
        limits,
      });
      expect(result.status).toBe('unavailable');
      expect(result.reason).toMatch(/RANGE_UNAVAILABLE/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects path traversal', async () => {
    const { root, fingerprint } = await writeGitRepo({
      'src/gamma.ts': 'ok\n',
    });
    try {
      const snapshot = snapshotFor(fingerprint, '../outside.ts', 1, 1);
      const result = await tool.retrieve({
        snapshot,
        filePath: '../outside.ts',
        startLine: 1,
        endLine: 1,
        repositoryRoot: root,
        limits,
      });
      expect(result.status).toBe('unavailable');
      expect(result.reason).toMatch(/PATH_ESCAPE/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects symlink escape', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'corelive-outside-'));
    writeFileSync(join(outside, 'secret.ts'), 'SECRET\n', 'utf8');
    const { root, fingerprint } = await writeGitRepo({
      'src/gamma.ts': 'ok\n',
    });
    try {
      const linkPath = join(root, 'src', 'escape.ts');
      symlinkSync(join(outside, 'secret.ts'), linkPath);
      // Fingerprint may change after adding untracked symlink; recompute.
      const { execFileSync } = await import('node:child_process');
      execFileSync('git', ['add', 'src/escape.ts'], { cwd: root });
      execFileSync('git', ['commit', '-m', 'link'], { cwd: root });
      const fp2 = await computeContentFingerprint(root);

      const snapshot = snapshotFor(fp2, 'src/escape.ts', 1, 1);
      const result = await tool.retrieve({
        snapshot,
        filePath: 'src/escape.ts',
        startLine: 1,
        endLine: 1,
        repositoryRoot: root,
        limits,
      });
      expect(result.status).toBe('unavailable');
      expect(result.reason).toMatch(/PATH_ESCAPE/);
      expect(result.content).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('truncates oversized excerpts as partial', async () => {
    const lines = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join(
      '\n',
    );
    const { root, fingerprint } = await writeGitRepo({
      'src/big.ts': lines + '\n',
    });
    try {
      const snapshot = snapshotFor(fingerprint, 'src/big.ts', 1, 200);
      const result = await tool.retrieve({
        snapshot,
        filePath: 'src/big.ts',
        startLine: 1,
        endLine: 200,
        repositoryRoot: root,
        limits: resolveLimits({ maxSourceLines: 5, maxSourceChars: 4000 }),
      });
      expect(result.status).toBe('partial');
      expect(result.truncated).toBe(true);
      expect(result.content?.split('\n').length).toBe(5);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('truncates by maxSourceChars even for a single line', async () => {
    const longLine = 'x'.repeat(500);
    const { root, fingerprint } = await writeGitRepo({
      'src/long.ts': longLine + '\n',
    });
    try {
      const snapshot = snapshotFor(fingerprint, 'src/long.ts', 1, 1);
      const result = await tool.retrieve({
        snapshot,
        filePath: 'src/long.ts',
        startLine: 1,
        endLine: 1,
        repositoryRoot: root,
        limits: resolveLimits({ maxSourceLines: 10, maxSourceChars: 120 }),
      });
      expect(result.status).toBe('partial');
      expect(result.truncated).toBe(true);
      expect(result.content?.length).toBeLessThanOrEqual(120);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('integrates with runAnalysis without mutating AnalysisReport schema', async () => {
    const source = `export function gamma(): boolean {\n  return true;\n}\n`;
    const { root, fingerprint } = await writeGitRepo({
      'src/gamma.ts': source,
    });
    try {
      const snapshot = snapshotFor(fingerprint, 'src/gamma.ts', 1, 3);
      const repo = new InMemoryGraphRepository(snapshot);
      const result = await runAnalysis(
        { operation: 'explain', symbol: 'gamma', noModel: true },
        {
          graphRepository: repo,
          logger: silentAnalysisLogger,
          repositoryRoot: root,
        },
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value).not.toHaveProperty('sourceEvidence');
      expect(result.sourceEvidence?.status).toBe('verified');
      expect(result.sourceEvidence?.content).toContain('gamma');

      const assembled = assembleContext(
        result.value.observed,
        result.value.derived,
        resolveLimits(),
        {
          filePath: 'src/gamma.ts',
          startLine: 1,
          endLine: 3,
          status: 'verified',
          content: source,
        },
      );
      expect(assembled.promptPayload.untrustedSource).toMatchObject({
        filePath: 'src/gamma.ts',
        status: 'verified',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
