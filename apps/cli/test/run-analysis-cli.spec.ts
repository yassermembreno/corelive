import { EdgeType, NodeType } from '@corelive/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runAnalysisMock = vi.hoisted(() => vi.fn());

vi.mock('@corelive/storage-sqlite', () => ({
  SqliteGraphRepository: vi.fn(function SqliteGraphRepository() {
    return { close: vi.fn() };
  }),
}));

vi.mock('@corelive/analysis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@corelive/analysis')>();
  return {
    ...actual,
    runAnalysis: runAnalysisMock,
    OllamaAdapter: vi.fn(function OllamaAdapter() {
      return {};
    }),
    presentReport: vi.fn(() => 'REPORT\n'),
    consoleAnalysisLogger: {},
  };
});

import {
  parseEdgeTypes,
  runAnalysisCli,
  toPresentationEvidence,
} from '../src/run-analysis-cli.js';

const minimalReport = {
  operation: 'explain',
  observed: { node: { name: '.reserve()' } },
};

describe('run-analysis-cli', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('parseEdgeTypes', () => {
    it('validates and parses types', () => {
      expect(parseEdgeTypes('CALLS')).toEqual([EdgeType.CALLS]);
      expect(() => parseEdgeTypes('BAD')).toThrow(/INVALID_EDGE_TYPE/);
    });
  });

  describe('toPresentationEvidence', () => {
    it('maps request and availability states', () => {
      expect(toPresentationEvidence(undefined, false)).toEqual({
        status: 'not_requested',
      });
      expect(toPresentationEvidence(null, true)).toMatchObject({
        status: 'unavailable',
      });
      expect(
        toPresentationEvidence(
          {
            status: 'found',
            filePath: 'a.ts',
            startLine: 1,
            endLine: 2,
            snapshotId: 's',
          },
          true,
        ),
      ).toMatchObject({ status: 'found', filePath: 'a.ts' });
    });
  });

  it('runAnalysisCli rejects invalid edge types', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      runAnalysisCli('explain', 'sym', { type: 'NOPE' }, '/db.sqlite'),
    ).resolves.toBe(1);
  });

  it('runAnalysisCli rejects invalid depth', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      runAnalysisCli('impact', 'sym', { depth: '1.5' }, '/db.sqlite'),
    ).resolves.toBe(1);
  });

  it('runAnalysisCli prints json report', async () => {
    runAnalysisMock.mockResolvedValue({
      ok: true,
      value: minimalReport,
      sourceEvidence: null,
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(
      runAnalysisCli('explain', '.reserve()', { json: true }, '/db.sqlite'),
    ).resolves.toBe(0);
    log.mockRestore();
  });

  it('runAnalysisCli prints human report with model skipped', async () => {
    runAnalysisMock.mockResolvedValue({
      ok: true,
      value: minimalReport,
      sourceEvidence: { status: 'found', filePath: 'svc.ts', snapshotId: 's' },
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(
      runAnalysisCli(
        'impact',
        'sym',
        { model: false, repo: '/checkout', debug: true },
        '/db.sqlite',
      ),
    ).resolves.toBe(0);
    log.mockRestore();
  });

  it('runAnalysisCli uses Ollama when model enabled', async () => {
    runAnalysisMock.mockResolvedValue({
      ok: true,
      value: minimalReport,
      sourceEvidence: null,
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(runAnalysisCli('explain', 'sym', {}, '/db.sqlite')).resolves.toBe(0);
    expect(runAnalysisMock).toHaveBeenCalled();
  });

  it('runAnalysisCli maps analysis errors', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const cases = [
      { code: 'SNAPSHOT_NOT_FOUND' as const },
      { code: 'SNAPSHOT_NOT_FOUND' as const, snapshotId: 'id' },
      { code: 'SYMBOL_NOT_FOUND' as const, symbol: 's' },
      {
        code: 'SYMBOL_AMBIGUOUS' as const,
        symbol: 's',
        candidates: [
          {
            id: 'c',
            name: 'C',
            type: NodeType.METHOD,
            location: { filePath: 'c.ts', startLine: 1 },
          },
        ],
      },
      {
        code: 'SYMBOL_AMBIGUOUS' as const,
        symbol: 's',
        candidates: [
          {
            id: 'c',
            name: 'C',
            type: NodeType.METHOD,
            location: { filePath: 'c.ts' },
          },
        ],
      },
      { code: 'INVALID_REQUEST' as const, message: 'bad' },
      { code: 'UNKNOWN' as const, detail: true },
    ];
    for (const error of cases) {
      runAnalysisMock.mockResolvedValueOnce({ ok: false, error });
      await expect(
        runAnalysisCli('explain', 'sym', { debug: true }, '/db.sqlite'),
      ).resolves.toBe(1);
    }
    runAnalysisMock.mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'SYMBOL_AMBIGUOUS',
        symbol: 's',
        candidates: [
          {
            id: 'c',
            name: 'C',
            type: NodeType.METHOD,
            location: { filePath: 'c.ts' },
          },
        ],
      },
    });
    await expect(runAnalysisCli('explain', 'sym', {}, '/db.sqlite')).resolves.toBe(
      1,
    );
    errSpy.mockRestore();
  });

  it('runAnalysisCli handles non-Error throws in parseEdgeTypes path', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      runAnalysisCli('explain', 'sym', { type: 'CALLS,BAD' }, '/db.sqlite'),
    ).resolves.toBe(1);
  });
});