import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  createStdioCapture,
  DefaultGraphifyRunner,
  killProcessGroup,
  STDIO_CAPTURE_MAX_BYTES,
} from '../src/graphify/runner/graphify-runner.js';

const fakeBin = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures/fake-graphify.mjs',
);

const DEFAULT_OUTPUT_MAX_BYTES = 512 * 1024 * 1024;

describe('createStdioCapture', () => {
  it('bounds accumulated bytes and stops appending', () => {
    const capture = createStdioCapture(16);
    capture.append(Buffer.from('abcdefghijklmnop'));
    capture.append(Buffer.from('SHOULD_NOT_APPEAR'));
    expect(capture.bytes).toBe(16);
    expect(capture.truncated).toBe(true);
    expect(capture.text).toBe('abcdefghijklmnop');
    expect(capture.text.includes('SHOULD_NOT')).toBe(false);
  });

  it('truncates an oversized first chunk', () => {
    const capture = createStdioCapture(8);
    capture.append(Buffer.from('abcdefghijklmnop'));
    expect(capture.bytes).toBe(8);
    expect(capture.text).toBe('abcdefgh');
    expect(capture.truncated).toBe(true);
    capture.append(Buffer.from('more'));
    expect(capture.bytes).toBe(8);
  });
});

describe('killProcessGroup', () => {
  it('does not throw for invalid pids', () => {
    expect(() => killProcessGroup(9_999_999)).not.toThrow();
  });
});

function withFakeBin(
  mode: string,
  fn: () => Promise<void>,
): Promise<void> {
  const previousBin = process.env.GRAPHIFY_BIN;
  const previousMode = process.env.GRAPHIFY_FAKE_MODE;
  process.env.GRAPHIFY_BIN = fakeBin;
  process.env.GRAPHIFY_FAKE_MODE = mode;
  return fn().finally(() => {
    if (previousBin === undefined) delete process.env.GRAPHIFY_BIN;
    else process.env.GRAPHIFY_BIN = previousBin;
    if (previousMode === undefined) delete process.env.GRAPHIFY_FAKE_MODE;
    else process.env.GRAPHIFY_FAKE_MODE = previousMode;
  });
}

describe('DefaultGraphifyRunner lifecycle', () => {
  it('returns TIMEOUT and terminates a hung child', async () => {
    const out = await mkdtemp(join(tmpdir(), 'corelive-runner-'));
    const runner = new DefaultGraphifyRunner();
    await withFakeBin('sleep', async () => {
      const result = await runner.execute({
        repositoryPath: out,
        outputDirectory: out,
        timeoutMs: 200,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe('TIMEOUT');
      }
    });
  }, 15_000);

  it('returns CANCELLED when AbortSignal fires', async () => {
    const out = await mkdtemp(join(tmpdir(), 'corelive-runner-'));
    const runner = new DefaultGraphifyRunner();
    const controller = new AbortController();
    await withFakeBin('sleep', async () => {
      const pending = runner.execute({
        repositoryPath: out,
        outputDirectory: out,
        timeoutMs: 30_000,
        signal: controller.signal,
      });
      setTimeout(() => controller.abort(), 100);
      const result = await pending;
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe('CANCELLED');
      }
    });
  }, 15_000);

  it('returns CANCELLED when the signal is already aborted', async () => {
    const out = await mkdtemp(join(tmpdir(), 'corelive-runner-'));
    const runner = new DefaultGraphifyRunner();
    const controller = new AbortController();
    controller.abort();
    await withFakeBin('ok-graph', async () => {
      const result = await runner.execute({
        repositoryPath: out,
        outputDirectory: out,
        signal: controller.signal,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toBe('CANCELLED');
    });
  });

  it('succeeds and resolves graph.json for ok-graph mode', async () => {
    const out = await mkdtemp(join(tmpdir(), 'corelive-runner-'));
    const runner = new DefaultGraphifyRunner();
    await withFakeBin('ok-graph', async () => {
      const result = await runner.execute({
        repositoryPath: out,
        outputDirectory: out,
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.exitCode).toBe(0);
        expect(result.value.graphJsonPath).toContain('graphify-out/graph.json');
        expect(result.value.toolVersion).toBe('0.9.16');
      }
    });
  });

  it('returns OUTPUT_MISSING when extract succeeds without output', async () => {
    const out = await mkdtemp(join(tmpdir(), 'corelive-runner-'));
    const runner = new DefaultGraphifyRunner();
    await withFakeBin('ok', async () => {
      const result = await runner.execute({
        repositoryPath: out,
        outputDirectory: out,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toBe('OUTPUT_MISSING');
    });
  });

  it('returns OUTPUT_TOO_LARGE when graph.json exceeds the cap', async () => {
    const out = await mkdtemp(join(tmpdir(), 'corelive-runner-'));
    const runner = new DefaultGraphifyRunner(64);
    await withFakeBin('big-graph', async () => {
      const result = await runner.execute({
        repositoryPath: out,
        outputDirectory: out,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toBe('OUTPUT_TOO_LARGE');
    });
  });

  it('returns INCOMPATIBLE_VERSION for unsupported graphify', async () => {
    const out = await mkdtemp(join(tmpdir(), 'corelive-runner-'));
    const runner = new DefaultGraphifyRunner();
    await withFakeBin('incompatible', async () => {
      const result = await runner.execute({
        repositoryPath: out,
        outputDirectory: out,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toBe('INCOMPATIBLE_VERSION');
    });
  });

  it('returns EXTRACTION_FAILED for version probe failures', async () => {
    const out = await mkdtemp(join(tmpdir(), 'corelive-runner-'));
    const runner = new DefaultGraphifyRunner();
    await withFakeBin('version-fail', async () => {
      const result = await runner.execute({
        repositoryPath: out,
        outputDirectory: out,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toBe('EXTRACTION_FAILED');
    });
  });

  it('returns EXTRACTION_FAILED when version output is empty', async () => {
    const out = await mkdtemp(join(tmpdir(), 'corelive-runner-'));
    const runner = new DefaultGraphifyRunner();
    await withFakeBin('version-empty', async () => {
      const result = await runner.execute({
        repositoryPath: out,
        outputDirectory: out,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toBe('EXTRACTION_FAILED');
    });
  });

  it('returns EXTRACTION_FAILED when extract exits non-zero', async () => {
    const out = await mkdtemp(join(tmpdir(), 'corelive-runner-'));
    const runner = new DefaultGraphifyRunner();
    await withFakeBin('extract-fail', async () => {
      const result = await runner.execute({
        repositoryPath: out,
        outputDirectory: out,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toBe('EXTRACTION_FAILED');
    });
  });

  it('returns TOOL_NOT_FOUND for missing binaries', async () => {
    const out = await mkdtemp(join(tmpdir(), 'corelive-runner-'));
    const runner = new DefaultGraphifyRunner();
    const previous = process.env.GRAPHIFY_BIN;
    process.env.GRAPHIFY_BIN = '/definitely/missing/graphify-bin';
    try {
      const result = await runner.execute({
        repositoryPath: out,
        outputDirectory: out,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toBe('TOOL_NOT_FOUND');
    } finally {
      if (previous === undefined) delete process.env.GRAPHIFY_BIN;
      else process.env.GRAPHIFY_BIN = previous;
    }
  });

  it('captures stdout without exceeding the default capture budget', async () => {
    const out = await mkdtemp(join(tmpdir(), 'corelive-runner-'));
    const runner = new DefaultGraphifyRunner(
      DEFAULT_OUTPUT_MAX_BYTES,
      STDIO_CAPTURE_MAX_BYTES,
    );
    await withFakeBin('flood', async () => {
      const result = await runner.execute({
        repositoryPath: out,
        outputDirectory: out,
      });
      expect(result.ok).toBe(false);
    });
  });
});
