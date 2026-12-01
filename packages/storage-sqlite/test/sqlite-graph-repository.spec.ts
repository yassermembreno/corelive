import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { UniqueViolationError } from '@corelive/core-engine';
import { GraphSource, NodeType, EdgeType } from '@corelive/domain';
import { describe, expect, it } from 'vitest';

import { SqliteGraphRepository } from '../src/sqlite-graph-repository.js';

function sampleSnapshot(id = 'snap_test_1') {
  return {
    id,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    identity: {
      sourceId: 'src_abc',
      dirty: false,
      contentFingerprint: 'fp_1',
      commitSha: 'deadbeef',
    },
    source: GraphSource.GRAPHIFY,
    nodes: [
      {
        id: 'graphify:a',
        type: NodeType.CLASS,
        name: 'A',
        metadata: {},
        location: { filePath: 'a.ts', startLine: 1 },
        evidence: [],
      },
    ],
    edges: [
      {
        id: 'edge_1',
        type: EdgeType.CALLS,
        source: 'graphify:a',
        target: 'graphify:a',
        metadata: {},
        evidence: [],
      },
    ],
  };
}

const extraction = {
  extractor: 'graphify' as const,
  extractorVersion: '0.9.16',
  canonicalSchemaVersion: '1',
  durationMs: 10,
};

describe('SqliteGraphRepository', () => {
  it('saves and loads a complete snapshot', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'corelive-sqlite-'));
    const dbPath = join(dir, 'corelive.sqlite');
    const repo = new SqliteGraphRepository(dbPath);

    try {
      const snapshot = sampleSnapshot();
      await repo.save(snapshot, extraction);

      const loaded = await repo.findByUniquenessKey({
        sourceId: 'src_abc',
        contentFingerprint: 'fp_1',
        extractor: 'graphify',
        extractorVersion: '0.9.16',
        canonicalSchemaVersion: '1',
      });

      expect(loaded?.id).toBe(snapshot.id);
      expect(loaded?.nodes).toHaveLength(1);
      expect(loaded?.edges).toHaveLength(1);
      expect(loaded?.identity.sourceId).toBe('src_abc');
    } finally {
      repo.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('throws UniqueViolationError on duplicate uniqueness key', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'corelive-sqlite-'));
    const dbPath = join(dir, 'corelive.sqlite');
    const repo = new SqliteGraphRepository(dbPath);

    try {
      await repo.save(sampleSnapshot('snap_a'), extraction);
      await expect(
        repo.save(sampleSnapshot('snap_b'), extraction),
      ).rejects.toBeInstanceOf(UniqueViolationError);
    } finally {
      repo.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('getById returns the complete snapshot', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'corelive-sqlite-'));
    const repo = new SqliteGraphRepository(join(dir, 'corelive.sqlite'));

    try {
      await repo.save(sampleSnapshot('snap_by_id'), extraction);
      const loaded = await repo.getById('snap_by_id');
      expect(loaded?.id).toBe('snap_by_id');
      expect(loaded?.nodes).toHaveLength(1);
      expect(loaded?.edges).toHaveLength(1);
      expect(await repo.getById('missing')).toBeNull();
    } finally {
      repo.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('findByUniquenessKey returns null when nothing matches', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'corelive-sqlite-'));
    const repo = new SqliteGraphRepository(join(dir, 'corelive.sqlite'));

    try {
      await repo.save(sampleSnapshot('snap_lookup'), extraction);
      const loaded = await repo.findByUniquenessKey({
        sourceId: 'src_abc',
        contentFingerprint: 'fp_missing',
        extractor: 'graphify',
        extractorVersion: '0.9.16',
        canonicalSchemaVersion: '1',
      });
      expect(loaded).toBeNull();
    } finally {
      repo.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('getLatest returns null on an empty database', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'corelive-sqlite-'));
    const repo = new SqliteGraphRepository(join(dir, 'corelive.sqlite'));

    try {
      expect(await repo.getLatest()).toBeNull();
    } finally {
      repo.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rethrows non-unique failures from save', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'corelive-sqlite-'));
    const repo = new SqliteGraphRepository(join(dir, 'corelive.sqlite'));

    try {
      await repo.save(sampleSnapshot('snap_closed'), extraction);
      repo.close();
      await expect(
        repo.save(sampleSnapshot('snap_after_close'), extraction),
      ).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('round-trips optional identity fields and defaults metadata', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'corelive-sqlite-'));
    const repo = new SqliteGraphRepository(join(dir, 'corelive.sqlite'));

    try {
      const snapshot = {
        ...sampleSnapshot('snap_optional'),
        identity: {
          sourceId: 'src_opt',
          dirty: true,
          contentFingerprint: 'fp_opt',
          repositoryUri: 'https://example.com/repo',
          commitSha: undefined,
        },
        nodes: [
          {
            id: 'graphify:file',
            type: NodeType.FILE,
            name: 'file.ts',
            location: { filePath: 'file.ts', startLine: 1 },
            evidence: undefined,
            metadata: undefined,
          },
        ],
        edges: [
          {
            id: 'edge_meta',
            type: EdgeType.IMPORTS,
            source: 'graphify:file',
            target: 'graphify:file',
            metadata: undefined,
            evidence: undefined,
          },
        ],
      };

      await repo.save(snapshot, extraction);
      const loaded = await repo.getById('snap_optional');
      expect(loaded?.identity.repositoryUri).toBe('https://example.com/repo');
      expect(loaded?.identity.commitSha).toBeUndefined();
      expect(loaded?.identity.dirty).toBe(true);
      expect(loaded?.nodes[0]?.metadata).toEqual({});
      expect(loaded?.nodes[0]?.evidence).toEqual([]);
    } finally {
      repo.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('throws a generic Error when insert fails after a closed connection', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'corelive-sqlite-'));
    const repo = new SqliteGraphRepository(join(dir, 'corelive.sqlite'));

    try {
      await repo.save(sampleSnapshot('snap_before_close'), extraction);
      const db = (repo as unknown as { db: { exec: (sql: string) => void } }).db;
      db.exec('BEGIN');
      repo.close();
      await expect(
        repo.save(sampleSnapshot('snap_after_force'), extraction),
      ).rejects.toBeInstanceOf(Error);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('getLatest is deterministic when created_at ties', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'corelive-sqlite-'));
    const repo = new SqliteGraphRepository(join(dir, 'corelive.sqlite'));
    const sameTime = new Date('2026-06-01T00:00:00.000Z');

    try {
      await repo.save(
        {
          ...sampleSnapshot('snap_aaa'),
          createdAt: sameTime,
          identity: {
            sourceId: 'src_1',
            dirty: false,
            contentFingerprint: 'fp_a',
          },
        },
        extraction,
      );
      await repo.save(
        {
          ...sampleSnapshot('snap_zzz'),
          createdAt: sameTime,
          identity: {
            sourceId: 'src_2',
            dirty: false,
            contentFingerprint: 'fp_z',
          },
        },
        extraction,
      );

      const latest = await repo.getLatest();
      expect(latest?.id).toBe('snap_zzz');
    } finally {
      repo.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
