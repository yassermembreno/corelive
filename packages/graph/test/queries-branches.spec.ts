import {
  EdgeType,
  GraphSource,
  NodeType,
  type GraphEdge,
  type GraphNode,
  type KnowledgeSnapshot,
} from '@corelive/domain';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_NEIGHBORHOOD_MAX_DEPTH,
  queryDependencies,
  queryDependents,
  queryEvidence,
  queryNeighborhood,
  queryPath,
  queryWhoCalls,
} from '../src/queries.js';

function node(id: string, name: string, extras?: Partial<GraphNode>): GraphNode {
  return {
    id,
    name,
    type: NodeType.METHOD,
    metadata: {},
    location: { filePath: `${name}.ts`, startLine: 1 },
    ...extras,
  };
}

function edge(id: string, type: EdgeType, source: string, target: string): GraphEdge {
  return { id, type, source, target, metadata: {}, evidence: [] };
}

function snapshot(nodes: GraphNode[], edges: GraphEdge[]): KnowledgeSnapshot {
  return {
    id: 'snap_branches',
    createdAt: new Date(),
    identity: { sourceId: 's', dirty: false, contentFingerprint: 'fp' },
    source: GraphSource.GRAPHIFY,
    nodes,
    edges,
  };
}

describe('queries branch coverage', () => {
  it('sorts direct neighborhood reaches by node id', () => {
    const hub = node('n_h', 'Hub');
    const left = node('n_a', 'A');
    const right = node('n_z', 'Z');
    const graph = snapshot(
      [hub, left, right],
      [
        edge('e_hz', EdgeType.CALLS, hub.id, right.id),
        edge('e_ha', EdgeType.CALLS, hub.id, left.id),
      ],
    );
    const result = queryNeighborhood(graph, hub.id, {
      direction: 'outgoing',
      maxDepth: 1,
    });
    expect(result?.direct.map((r) => r.node.id)).toEqual(['n_a', 'n_z']);
  });

  it('orders whoCalls hits by caller id', () => {
    const callee = node('n_callee', 'Callee');
    const callerZ = node('n_z', 'Z');
    const callerA = node('n_a', 'A');
    const graph = snapshot(
      [callee, callerZ, callerA],
      [
        edge('e_z', EdgeType.CALLS, callerZ.id, callee.id),
        edge('e_a', EdgeType.CALLS, callerA.id, callee.id),
      ],
    );
    expect(queryWhoCalls(graph, callee.id).map((h) => h.node.id)).toEqual([
      'n_a',
      'n_z',
    ]);
  });
  it('sorts outgoing path candidates by target id then edge id', () => {
    const from = node('n_from', 'From');
    const midZ = node('n_z', 'Z');
    const midA = node('n_a', 'A');
    const to = node('n_to', 'To');
    const graph = snapshot(
      [from, midZ, midA, to],
      [
        edge('e_to_z', EdgeType.CALLS, from.id, midZ.id),
        edge('e_to_a', EdgeType.CALLS, from.id, midA.id),
        edge('e_z_dup', EdgeType.CALLS, midZ.id, to.id),
        edge('e_z', EdgeType.CALLS, midZ.id, to.id),
        edge('e_a', EdgeType.CALLS, midA.id, to.id),
      ],
    );
    const path = queryPath(graph, from.id, to.id);
    expect(path).toMatchObject({ status: 'found' });
    if (path.status === 'found') {
      expect(path.edges.map((e) => e.id)).toEqual(['e_to_a', 'e_a']);
    }
  });

  it('filters dependents and dependencies with explicit empty edge types', () => {
    const center = node('n_center', 'Center');
    const left = node('n_left', 'Left');
    const graph = snapshot(
      [center, left],
      [
        edge('e_call', EdgeType.CALLS, left.id, center.id),
        edge('e_contains', EdgeType.CONTAINS, left.id, center.id),
      ],
    );
    expect(queryDependents(graph, center.id, { edgeTypes: [] })).toHaveLength(2);
    expect(queryDependencies(graph, left.id, { edgeTypes: [EdgeType.CALLS] })).toHaveLength(
      1,
    );
  });

  it('walks incoming neighborhoods and uses default max depth', () => {
    const root = node('n_root', 'Root');
    const mid = node('n_mid', 'Mid');
    const leaf = node('n_leaf', 'Leaf');
    const graph = snapshot(
      [root, mid, leaf],
      [
        edge('e_rm', EdgeType.CALLS, root.id, mid.id),
        edge('e_ml', EdgeType.CALLS, mid.id, leaf.id),
      ],
    );
    const result = queryNeighborhood(graph, leaf.id, {
      direction: 'incoming',
    });
    expect(result?.maxDepth).toBe(DEFAULT_NEIGHBORHOOD_MAX_DEPTH);
    expect(result?.direct.map((r) => r.node.id)).toEqual(['n_mid']);
    expect(result?.transitive.map((r) => r.node.id)).toEqual(['n_root']);
  });

  it('sorts incident evidence edges by id and preserves missing arrays', () => {
    const a = node('n_a', 'A', { evidence: undefined });
    const b = node('n_b', 'B');
    const graph = snapshot(
      [a, b],
      [
        edge('e_z', EdgeType.CALLS, b.id, a.id),
        edge('e_a', EdgeType.CALLS, b.id, a.id),
      ],
    );
    const result = queryEvidence(graph, a.id);
    expect(result?.nodeEvidence).toEqual([]);
    expect(result?.incidentEdges.map((e) => e.edge.id)).toEqual(['e_a', 'e_z']);
    expect(result?.incidentEdges[0]?.evidence).toEqual([]);
  });

  it('orders incoming neighborhood expansions by source id', () => {
    const target = node('n_tgt', 'Target');
    const srcB = node('n_b', 'B');
    const srcA = node('n_a', 'A');
    const graph = snapshot(
      [target, srcB, srcA],
      [
        edge('e_b', EdgeType.CALLS, srcB.id, target.id),
        edge('e_a', EdgeType.CALLS, srcA.id, target.id),
        edge('e_a_dup', EdgeType.CALLS, srcA.id, target.id),
      ],
    );
    const result = queryNeighborhood(graph, target.id, {
      direction: 'incoming',
      maxDepth: 1,
      edgeTypes: [EdgeType.CALLS],
    });
    expect(result?.direct.map((r) => r.node.id)).toEqual(['n_a', 'n_b']);
  });

  it('handles parallel edges with identical endpoints when pathfinding', () => {
    const from = node('n_from', 'From');
    const to = node('n_to', 'To');
    const graph = snapshot(
      [from, to],
      [
        edge('e_dup_b', EdgeType.CALLS, from.id, to.id),
        edge('e_dup_a', EdgeType.CALLS, from.id, to.id),
      ],
    );
    const path = queryPath(graph, from.id, to.id);
    expect(path.status).toBe('found');
    if (path.status === 'found') {
      expect(path.edges[0]?.id).toBe('e_dup_a');
    }
  });

  it('skips outgoing dependencies whose targets are not present', () => {
    const source = node('n_src', 'Src');
    const graph = snapshot(
      [source],
      [edge('e_out', EdgeType.CALLS, source.id, 'missing_target')],
    );
    expect(queryDependencies(graph, source.id)).toEqual([]);
  });
});