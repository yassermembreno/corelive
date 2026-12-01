import { EdgeType, NodeType } from '@corelive/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const serviceMock = vi.hoisted(() => ({
  whoCalls: vi.fn(),
  dependents: vi.fn(),
  dependencies: vi.fn(),
  path: vi.fn(),
  evidence: vi.fn(),
}));

const repoMock = vi.hoisted(() => ({
  close: vi.fn(),
  getById: vi.fn(),
}));

const sourceEvidenceRetrieve = vi.hoisted(() => vi.fn());

vi.mock('@corelive/storage-sqlite', () => ({
  SqliteGraphRepository: vi.fn(function SqliteGraphRepository() {
    return repoMock;
  }),
}));

vi.mock('@corelive/core-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@corelive/core-engine')>();
  return {
    ...actual,
    SnapshotQueryService: vi.fn(function SnapshotQueryService() {
      return serviceMock;
    }),
  };
});

vi.mock('@corelive/analysis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@corelive/analysis')>();
  return {
    ...actual,
    presentWhoCalls: vi.fn(() => 'WHO_CALLS\n'),
    presentDependents: vi.fn(() => 'DEPENDENTS\n'),
    presentDependencies: vi.fn(() => 'DEPENDENCIES\n'),
    presentPath: vi.fn(() => 'PATH\n'),
    presentEvidence: vi.fn(() => 'EVIDENCE\n'),
    SourceEvidenceTool: vi.fn(function SourceEvidenceTool() {
      return { retrieve: sourceEvidenceRetrieve };
    }),
    resolveLimits: vi.fn(() => ({})),
  };
});

import {
  parseEdgeTypes,
  printQueryError,
  runDependencies,
  runDependents,
  runEvidence,
  runPath,
  runWhoCalls,
} from '../src/query-cli.js';

const symbolNode = {
  id: 'n1',
  name: '.reserve()',
  type: NodeType.METHOD,
  metadata: {},
  location: { filePath: 'svc.ts', startLine: 2 },
  evidence: [],
};

describe('query-cli', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repoMock.getById.mockResolvedValue({
      id: 'snap',
      nodes: [symbolNode],
      edges: [],
    });
    sourceEvidenceRetrieve.mockResolvedValue({
      status: 'found',
      filePath: 'svc.ts',
      snapshotId: 'snap',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('parseEdgeTypes', () => {
    it('returns undefined for empty input', () => {
      expect(parseEdgeTypes(undefined)).toBeUndefined();
    });

    it('parses comma-separated edge types', () => {
      expect(parseEdgeTypes(' CALLS , IMPORTS ')).toEqual([
        EdgeType.CALLS,
        EdgeType.IMPORTS,
      ]);
    });

    it('throws on invalid edge type', () => {
      expect(() => parseEdgeTypes('CALLS,BAD')).toThrow(/INVALID_EDGE_TYPE/);
    });
  });

  describe('printQueryError', () => {
    it('prints snapshot, symbol, and ambiguous errors', () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      printQueryError({ code: 'SNAPSHOT_NOT_FOUND' });
      printQueryError({ code: 'SNAPSHOT_NOT_FOUND', snapshotId: 'x' });
      printQueryError({ code: 'SYMBOL_NOT_FOUND', symbol: 'sym' });
      printQueryError({
        code: 'SYMBOL_AMBIGUOUS',
        symbol: 'sym',
        candidates: [
          {
            id: 'a',
            name: 'A',
            type: NodeType.METHOD,
            location: { filePath: 'a.ts', startLine: 1 },
          },
        ],
      });
      printQueryError(
        {
          code: 'SYMBOL_AMBIGUOUS',
          symbol: 'sym',
          candidates: [
            {
              id: 'a',
              name: 'A',
              type: NodeType.METHOD,
              location: { filePath: 'a.ts' },
            },
          ],
        },
        true,
      );
      expect(errSpy.mock.calls.length).toBeGreaterThan(4);
      errSpy.mockRestore();
    });
  });

  it('runWhoCalls prints text output', async () => {
    serviceMock.whoCalls.mockResolvedValue({
      ok: true,
      value: { snapshotId: 'snap', symbol: symbolNode, hits: [] },
    });
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await expect(runWhoCalls('.reserve()', {}, '/db.sqlite')).resolves.toBe(0);
    write.mockRestore();
  });

  it('runWhoCalls emits json on --json', async () => {
    serviceMock.whoCalls.mockResolvedValue({
      ok: true,
      value: { snapshotId: 'snap', symbol: symbolNode, hits: [] },
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(
      runWhoCalls('.reserve()', { json: true }, '/db.sqlite'),
    ).resolves.toBe(0);
    log.mockRestore();
  });

  it('runWhoCalls maps query errors to exit 1', async () => {
    serviceMock.whoCalls.mockResolvedValue({
      ok: false,
      error: { code: 'SYMBOL_NOT_FOUND', symbol: 'x' },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(runWhoCalls('x', {}, '/db.sqlite')).resolves.toBe(1);
  });

  it('runDependents maps service errors', async () => {
    serviceMock.dependents.mockResolvedValue({
      ok: false,
      error: { code: 'SYMBOL_NOT_FOUND', symbol: 'sym' },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await expect(runDependents('sym', {}, '/db.sqlite')).resolves.toBe(1);
  });

  it('runDependents rejects invalid --type', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      runDependents('sym', { type: 'NOPE' }, '/db.sqlite'),
    ).resolves.toBe(1);
  });

  it('runDependents supports json and filters', async () => {
    serviceMock.dependents.mockResolvedValue({
      ok: true,
      value: { snapshotId: 'snap', symbol: symbolNode, hits: [] },
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(
      runDependents('sym', { type: 'CALLS', json: true }, '/db.sqlite'),
    ).resolves.toBe(0);
  });

  it('runDependencies handles failures', async () => {
    serviceMock.dependencies.mockResolvedValue({
      ok: false,
      error: { code: 'SNAPSHOT_NOT_FOUND' },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(runDependencies('sym', {}, '/db.sqlite')).resolves.toBe(1);
  });

  it('runDependencies prints human output', async () => {
    serviceMock.dependencies.mockResolvedValue({
      ok: true,
      value: { snapshotId: 'snap', symbol: symbolNode, hits: [] },
    });
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await expect(runDependencies('sym', {}, '/db.sqlite')).resolves.toBe(0);
  });

  it('runPath maps query errors to exit 1', async () => {
    serviceMock.path.mockResolvedValue({
      ok: false,
      error: { code: 'SYMBOL_NOT_FOUND', symbol: 'x' },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(runPath('a', 'b', {}, '/db.sqlite')).resolves.toBe(1);
  });

  it('runPath exits 2 when no_path', async () => {
    serviceMock.path.mockResolvedValue({
      ok: true,
      value: {
        snapshotId: 'snap',
        from: symbolNode,
        to: symbolNode,
        path: { status: 'no_path', nodes: [] },
      },
    });
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await expect(runPath('a', 'b', {}, '/db.sqlite')).resolves.toBe(2);
  });

  it('runPath json mode returns 2 on no_path', async () => {
    serviceMock.path.mockResolvedValue({
      ok: true,
      value: {
        snapshotId: 'snap',
        from: symbolNode,
        to: symbolNode,
        path: { status: 'no_path', nodes: [] },
      },
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(runPath('a', 'b', { json: true }, '/db.sqlite')).resolves.toBe(2);
  });

  it('runPath succeeds for found path', async () => {
    serviceMock.path.mockResolvedValue({
      ok: true,
      value: {
        snapshotId: 'snap',
        from: symbolNode,
        to: symbolNode,
        path: { status: 'found', nodes: ['n1'] },
      },
    });
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await expect(runPath('a', 'b', {}, '/db.sqlite')).resolves.toBe(0);
  });

  it('runEvidence surfaces query errors', async () => {
    serviceMock.evidence.mockResolvedValue({
      ok: false,
      error: { code: 'SYMBOL_NOT_FOUND', symbol: 'sym' },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(runEvidence('sym', {}, '/db.sqlite')).resolves.toBe(1);
  });

  it('runEvidence attaches optional source evidence', async () => {
    serviceMock.evidence.mockResolvedValue({
      ok: true,
      value: {
        snapshotId: 'snap',
        evidence: {
          node: symbolNode,
          incoming: [],
          outgoing: [],
        },
      },
    });
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await expect(
      runEvidence('sym', { repo: '/checkout' }, '/db.sqlite'),
    ).resolves.toBe(0);
    expect(sourceEvidenceRetrieve).toHaveBeenCalled();
  });

  it('runEvidence json skips presentation', async () => {
    serviceMock.evidence.mockResolvedValue({
      ok: true,
      value: {
        snapshotId: 'snap',
        evidence: { node: symbolNode, incoming: [], outgoing: [] },
      },
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(runEvidence('sym', { json: true }, '/db.sqlite')).resolves.toBe(0);
  });

  it('runEvidence handles missing snapshot for source evidence', async () => {
    repoMock.getById.mockResolvedValue(null);
    serviceMock.evidence.mockResolvedValue({
      ok: true,
      value: {
        snapshotId: 'snap',
        evidence: { node: symbolNode, incoming: [], outgoing: [] },
      },
    });
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await expect(runEvidence('sym', { repo: '/r' }, '/db.sqlite')).resolves.toBe(0);
  });
});