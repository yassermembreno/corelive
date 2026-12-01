import { describe, expect, it } from 'vitest';

import { GraphSource } from '@corelive/domain';

import { IndexError } from '../src/errors/index-error.js';
import { UniqueViolationError } from '../src/errors/unique-violation-error.js';
import { IndexRepository } from '../src/index-repository.js';
import type { GraphRepository } from '../src/ports/graph-repository.js';
import type {
  SourceIndexResult,
  SourceIndexer,
} from '../src/ports/source-indexer.js';

function makeSnapshot(id: string) {
  return {
    id,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    identity: {
      sourceId: 'src_abc123',
      contentFingerprint: 'fp_deadbeef',
      dirty: false,
    },
    nodes: [],
    edges: [],
    source: GraphSource.GRAPHIFY,
  };
}

describe('IndexRepository', () => {
  it('returns UNCHANGED when persistence hits a UNIQUE violation', async () => {
    const existing = makeSnapshot('snap_existing');
    const incoming = makeSnapshot('snap_incoming');

    const result: SourceIndexResult = {
      snapshot: incoming,
      identity: incoming.identity,
      warnings: [],
      extraction: {
        extractor: 'graphify',
        extractorVersion: '0.9.16',
        canonicalSchemaVersion: '1',
        durationMs: 12,
      },
    };

    const sourceIndexer: SourceIndexer = {
      index: async () => result,
    };

    let saveCalls = 0;
    const graphRepository: GraphRepository = {
      save: async () => {
        saveCalls += 1;
        throw new UniqueViolationError();
      },
      findByUniquenessKey: async () => existing,
      getById: async () => null,
      getLatest: async () => null,
    };

    const repository = new IndexRepository(sourceIndexer, graphRepository);
    const outcome = await repository.index({ sourcePath: '/tmp/example' });

    expect(saveCalls).toBe(1);
    expect(outcome).toEqual({
      status: 'UNCHANGED',
      snapshotId: 'snap_existing',
    });
  });

  it('returns INDEXED when persistence succeeds', async () => {
    const snapshot = makeSnapshot('snap_new');

    const sourceIndexer: SourceIndexer = {
      index: async () => ({
        snapshot,
        identity: snapshot.identity,
        warnings: [{ code: 'TEST', message: 'warn' }],
        extraction: {
          extractor: 'graphify',
          extractorVersion: '0.9.16',
          canonicalSchemaVersion: '1',
          durationMs: 5,
        },
      }),
    };

    const graphRepository: GraphRepository = {
      save: async () => undefined,
      findByUniquenessKey: async () => null,
      getById: async () => null,
      getLatest: async () => null,
    };

    const repository = new IndexRepository(sourceIndexer, graphRepository);
    const outcome = await repository.index({ sourcePath: '/tmp/example' });

    expect(outcome).toEqual({
      status: 'INDEXED',
      snapshotId: 'snap_new',
      warnings: [{ code: 'TEST', message: 'warn' }],
    });
  });

  it('returns FAILED on non-unique persistence errors', async () => {
    const snapshot = makeSnapshot('snap_fail');
    const sourceIndexer: SourceIndexer = {
      index: async () => ({
        snapshot,
        identity: snapshot.identity,
        warnings: [],
        extraction: {
          extractor: 'graphify',
          extractorVersion: '1',
          canonicalSchemaVersion: '1',
          durationMs: 1,
        },
      }),
    };
    const graphRepository: GraphRepository = {
      save: async () => {
        throw new Error('disk full');
      },
      findByUniquenessKey: async () => null,
      getById: async () => null,
      getLatest: async () => null,
    };

    const outcome = await new IndexRepository(
      sourceIndexer,
      graphRepository,
    ).index({ sourcePath: '/tmp/example' });

    expect(outcome).toEqual({
      status: 'FAILED',
      stage: 'persist',
      failure: 'PERSISTENCE_FAILED',
      message: 'disk full',
    });
  });

  it('returns FAILED when UNIQUE violation has no matching snapshot', async () => {
    const snapshot = makeSnapshot('snap_dup');
    const sourceIndexer: SourceIndexer = {
      index: async () => ({
        snapshot,
        identity: snapshot.identity,
        warnings: [],
        extraction: {
          extractor: 'graphify',
          extractorVersion: '1',
          canonicalSchemaVersion: '1',
          durationMs: 1,
        },
      }),
    };
    const graphRepository: GraphRepository = {
      save: async () => {
        throw new UniqueViolationError();
      },
      findByUniquenessKey: async () => null,
      getById: async () => null,
      getLatest: async () => null,
    };

    const outcome = await new IndexRepository(
      sourceIndexer,
      graphRepository,
    ).index({ sourcePath: '/tmp/example' });

    expect(outcome.status).toBe('FAILED');
    if (outcome.status === 'FAILED') {
      expect(outcome.stage).toBe('persist');
      expect(outcome.failure).toBe('PERSISTENCE_FAILED');
    }
  });

  it('maps IndexError from the source indexer', async () => {
    const sourceIndexer: SourceIndexer = {
      index: async () => {
        throw new IndexError('SOURCE_NOT_FOUND', 'identity', 'missing source');
      },
    };
    const graphRepository: GraphRepository = {
      save: async () => undefined,
      findByUniquenessKey: async () => null,
      getById: async () => null,
      getLatest: async () => null,
    };

    const outcome = await new IndexRepository(
      sourceIndexer,
      graphRepository,
    ).index({ sourcePath: '/nope' });

    expect(outcome).toEqual({
      status: 'FAILED',
      stage: 'identity',
      failure: 'SOURCE_NOT_FOUND',
      message: 'missing source',
    });
  });

  it('maps unexpected extraction failures', async () => {
    const sourceIndexer: SourceIndexer = {
      index: async () => {
        throw 'boom';
      },
    };
    const graphRepository: GraphRepository = {
      save: async () => undefined,
      findByUniquenessKey: async () => null,
      getById: async () => null,
      getLatest: async () => null,
    };

    const outcome = await new IndexRepository(
      sourceIndexer,
      graphRepository,
    ).index({ sourcePath: '/tmp' });

    expect(outcome).toEqual({
      status: 'FAILED',
      stage: 'extract',
      failure: 'EXTRACTION_FAILED',
      message: 'boom',
    });
  });
});
