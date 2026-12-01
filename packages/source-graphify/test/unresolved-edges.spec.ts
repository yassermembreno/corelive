import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { EdgeType, GraphSource, NodeType } from '@corelive/domain';
import { describe, expect, it } from 'vitest';

import { GraphifySourceIndexer } from '../src/graphify/graphify-source-indexer.js';
import { partitionResolvedEdges } from '../src/graphify/mapping/unresolved-edges.js';
import { KnowledgeSnapshotValidator } from '../src/graphify/validation/knowledge-snapshot-validator.js';

const unresolvedFixture = resolve(
  dirname(fileURLToPath(import.meta.url)),
  './fixtures/unresolved-refs/graph.json',
);

const fakeIdentity = {
  sourceId: 'src_unresolved',
  contentFingerprint: 'fp_unresolved',
  dirty: false,
};

describe('partitionResolvedEdges', () => {
  it('drops edges to missing endpoints and emits UNRESOLVED_EDGE_ENDPOINT', async () => {
    const indexer = new GraphifySourceIndexer();
    const result = await indexer.indexFromGraphJson({
      graphJsonPath: unresolvedFixture,
      identity: fakeIdentity,
    });

    expect(result.warnings.length).toBeGreaterThan(0);
    expect(
      result.warnings.every((w) => w.code === 'UNRESOLVED_EDGE_ENDPOINT'),
    ).toBe(true);
    expect(result.warnings[0]?.details).toMatchObject({
      droppedCount: 2,
      bySourceRelation: { imports_from: 2 },
    });

    const nodeIds = new Set(result.snapshot.nodes.map((n) => n.id));
    expect(result.snapshot.edges.length).toBe(1);
    for (const edge of result.snapshot.edges) {
      expect(nodeIds.has(edge.source)).toBe(true);
      expect(nodeIds.has(edge.target)).toBe(true);
    }
    expect(result.snapshot.edges[0]?.type).toBe(EdgeType.IMPORTS);
    expect(
      result.snapshot.edges.some((e) => e.target.includes('ref_node_path')),
    ).toBe(false);

    expect(() =>
      new KnowledgeSnapshotValidator().validate(result.snapshot),
    ).not.toThrow();
  });

  it('validator still rejects dangling edges if partition is skipped', () => {
    const validator = new KnowledgeSnapshotValidator();
    const open = {
      id: 'snap_open',
      createdAt: new Date(),
      identity: fakeIdentity,
      source: GraphSource.GRAPHIFY,
      nodes: [
        {
          id: 'graphify:a',
          type: NodeType.FILE,
          name: 'a.js',
          location: { filePath: 'a.js' },
          evidence: [],
          metadata: { producer: 'graphify' },
        },
      ],
      edges: [
        {
          id: 'edge_dangling',
          type: EdgeType.IMPORTS,
          source: 'graphify:a',
          target: 'graphify:ref_node_path',
          metadata: {
            producer: 'graphify',
            sourceRelation: 'imports_from',
          },
          evidence: [],
        },
      ],
    };

    expect(() => validator.validate(open)).toThrow(/missing target/);

    const closed = partitionResolvedEdges(open);
    expect(closed.stats.droppedCount).toBe(1);
    expect(closed.snapshot.edges).toEqual([]);
    expect(() => validator.validate(closed.snapshot)).not.toThrow();
  });

  it('records missing sources and caps per-edge warnings at 50', () => {
    const edges = Array.from({ length: 55 }, (_, index) => ({
      id: `edge_${index}`,
      type: EdgeType.IMPORTS,
      source: `graphify:ref_node_${index}`,
      target: 'graphify:present',
      metadata: { producer: 'graphify', sourceRelation: 'imports_from' },
      evidence: [],
    }));
    const open = {
      id: 'snap_many',
      createdAt: new Date(),
      identity: fakeIdentity,
      source: GraphSource.GRAPHIFY,
      nodes: [
        {
          id: 'graphify:present',
          type: NodeType.FILE,
          name: 'present.ts',
          location: { filePath: 'present.ts' },
          evidence: [],
          metadata: {},
        },
      ],
      edges,
    };

    const closed = partitionResolvedEdges(open);
    expect(closed.stats.droppedCount).toBe(55);
    expect(closed.warnings.some((w) => w.message.includes('omitted from detail'))).toBe(
      true,
    );

    const sourceOnly = partitionResolvedEdges({
      ...open,
      edges: [
        {
          id: 'edge_source',
          type: EdgeType.RELATED_TO,
          source: 'graphify:ref_only_source',
          target: 'graphify:present',
          metadata: {},
          evidence: [],
        },
      ],
    });
    expect(sourceOnly.stats.missingEndpointSamples).toContain(
      'graphify:ref_only_source',
    );
  });
});
