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
  queryDependencies,
  queryDependents,
  queryEvidence,
  queryNeighborhood,
  queryPath,
  queryWhoCalls,
} from '../src/queries.js';
import { resolveSymbol } from '../src/resolve-symbol.js';

function node(
  id: string,
  name: string,
  extras?: Partial<GraphNode>,
): GraphNode {
  return {
    id,
    name,
    type: NodeType.METHOD,
    metadata: {},
    location: { filePath: `${name}.ts`, startLine: 1 },
    evidence: [
      {
        id: `ev_${id}`,
        source: 'graphify',
        origin: 'ast',
        filePath: `${name}.ts`,
        location: 'L1',
      },
    ],
    ...extras,
  };
}

function edge(
  id: string,
  type: EdgeType,
  source: string,
  target: string,
): GraphEdge {
  return {
    id,
    type,
    source,
    target,
    metadata: {},
    evidence: [
      {
        id: `ev_${id}`,
        source: 'graphify',
        origin: 'ast',
        filePath: 'src/controller.ts',
        location: 'L7',
      },
    ],
  };
}

function snapshot(nodes: GraphNode[], edges: GraphEdge[]): KnowledgeSnapshot {
  return {
    id: 'snap_test',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    identity: {
      sourceId: 'src_test',
      dirty: false,
      contentFingerprint: 'fp_test',
    },
    source: GraphSource.GRAPHIFY,
    nodes,
    edges,
  };
}

/** Mini-repo mental model: PublicController.create → .reserve() */
const create = node('n_create', '.create()');
const reserve = node('n_reserve', '.reserve()');
const controller = node('n_controller', 'PublicController', {
  type: NodeType.CLASS,
});
const service = node('n_service', 'PublicReservationService', {
  type: NodeType.CLASS,
});

const mini = snapshot(
  [controller, create, service, reserve],
  [
    edge('e_contains_c', EdgeType.CONTAINS, controller.id, create.id),
    edge('e_contains_s', EdgeType.CONTAINS, service.id, reserve.id),
    edge('e_calls', EdgeType.CALLS, create.id, reserve.id),
  ],
);

describe('resolveSymbol', () => {
  it('prefers exact id over name', () => {
    const result = resolveSymbol(mini, 'n_reserve');
    expect(result).toEqual({ status: 'found', node: reserve });
  });

  it('resolves unique Graphify-style names', () => {
    const result = resolveSymbol(mini, '.reserve()');
    expect(result).toEqual({ status: 'found', node: reserve });
  });

  it('returns ambiguous candidates sorted by id', () => {
    const dup = snapshot(
      [
        node('n_b', 'Shared'),
        node('n_a', 'Shared'),
        node('n_c', 'Other'),
      ],
      [],
    );
    const result = resolveSymbol(dup, 'Shared');
    expect(result.status).toBe('ambiguous');
    if (result.status === 'ambiguous') {
      expect(result.candidates.map((c) => c.id)).toEqual(['n_a', 'n_b']);
    }
  });

  it('returns not_found for unknown symbols', () => {
    expect(resolveSymbol(mini, 'Missing').status).toBe('not_found');
  });
});

describe('queryWhoCalls', () => {
  it('returns callers via incoming CALLS only', () => {
    const hits = queryWhoCalls(mini, reserve.id);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.node.name).toBe('.create()');
    expect(hits[0]?.edge.type).toBe(EdgeType.CALLS);
  });

  it('does not expand class-wide callers', () => {
    expect(queryWhoCalls(mini, service.id)).toEqual([]);
  });
});

describe('queryDependents / queryDependencies', () => {
  it('lists dependents (incoming) and can filter by type', () => {
    const all = queryDependents(mini, reserve.id);
    expect(all.map((h) => h.edge.type).sort()).toEqual([
      EdgeType.CALLS,
      EdgeType.CONTAINS,
    ]);

    const callsOnly = queryDependents(mini, reserve.id, {
      edgeTypes: [EdgeType.CALLS],
    });
    expect(callsOnly).toHaveLength(1);
    expect(callsOnly[0]?.node.name).toBe('.create()');
  });

  it('lists dependencies (outgoing)', () => {
    const deps = queryDependencies(mini, create.id);
    expect(deps.map((h) => h.node.name)).toEqual(['.reserve()']);
  });

  it('returns empty for isolated nodes', () => {
    const alone = snapshot([node('n_alone', 'Alone')], []);
    expect(queryDependents(alone, 'n_alone')).toEqual([]);
    expect(queryDependencies(alone, 'n_alone')).toEqual([]);
  });
});

describe('queryPath', () => {
  it('finds the shortest directed path', () => {
    const result = queryPath(mini, create.id, reserve.id);
    expect(result.status).toBe('found');
    if (result.status === 'found') {
      expect(result.nodes.map((n) => n.name)).toEqual([
        '.create()',
        '.reserve()',
      ]);
      expect(result.edges).toHaveLength(1);
    }
  });

  it('is deterministic on multi-path graphs via lexical neighbor order', () => {
    const a = node('n_a', 'A');
    const b = node('n_b', 'B');
    const c = node('n_c', 'C');
    const d = node('n_d', 'D');
    const multi = snapshot(
      [a, b, c, d],
      [
        edge('e_ac', EdgeType.CALLS, a.id, c.id),
        edge('e_ab', EdgeType.CALLS, a.id, b.id),
        edge('e_bd', EdgeType.CALLS, b.id, d.id),
        edge('e_cd', EdgeType.CALLS, c.id, d.id),
      ],
    );

    const result = queryPath(multi, a.id, d.id);
    expect(result.status).toBe('found');
    if (result.status === 'found') {
      // BFS with lexical expand: b before c → path A→B→D
      expect(result.nodes.map((n) => n.id)).toEqual(['n_a', 'n_b', 'n_d']);
    }
  });

  it('handles cycles without looping forever', () => {
    const a = node('n_a', 'A');
    const b = node('n_b', 'B');
    const cyclic = snapshot(
      [a, b],
      [
        edge('e_ab', EdgeType.CALLS, a.id, b.id),
        edge('e_ba', EdgeType.CALLS, b.id, a.id),
      ],
    );
    const result = queryPath(cyclic, a.id, b.id);
    expect(result.status).toBe('found');
  });

  it('returns NO_PATH when unreachable', () => {
    const a = node('n_a', 'A');
    const b = node('n_b', 'B');
    const disconnected = snapshot([a, b], []);
    expect(queryPath(disconnected, a.id, b.id)).toEqual({
      status: 'no_path',
      reason: 'NO_PATH',
    });
  });

  it('returns MAX_DEPTH_REACHED when depth limit blocks the path', () => {
    const n0 = node('n0', 'N0');
    const n1 = node('n1', 'N1');
    const n2 = node('n2', 'N2');
    const chain = snapshot(
      [n0, n1, n2],
      [
        edge('e01', EdgeType.CALLS, n0.id, n1.id),
        edge('e12', EdgeType.CALLS, n1.id, n2.id),
      ],
    );
    expect(queryPath(chain, n0.id, n2.id, { maxDepth: 1 })).toEqual({
      status: 'no_path',
      reason: 'MAX_DEPTH_REACHED',
    });
  });

  it('maxDepth 0 allows only identity; neighbors yield MAX_DEPTH_REACHED', () => {
    expect(queryPath(mini, create.id, create.id, { maxDepth: 0 })).toEqual({
      status: 'found',
      nodes: [create],
      edges: [],
    });
    expect(queryPath(mini, create.id, reserve.id, { maxDepth: 0 })).toEqual({
      status: 'no_path',
      reason: 'MAX_DEPTH_REACHED',
    });
  });

  it('returns NO_PATH for disconnected nodes without truncated frontier', () => {
    const a = node('n_a', 'A');
    const b = node('n_b', 'B');
    const c = node('n_c', 'C');
    // A→B only; C unreachable; no depth truncation
    const g = snapshot(
      [a, b, c],
      [edge('e_ab', EdgeType.CALLS, a.id, b.id)],
    );
    expect(queryPath(g, a.id, c.id, { maxDepth: 20 })).toEqual({
      status: 'no_path',
      reason: 'NO_PATH',
    });
  });
});

describe('queryEvidence', () => {
  it('exposes original node and incident edge evidence', () => {
    const result = queryEvidence(mini, reserve.id);
    expect(result?.node.name).toBe('.reserve()');
    expect(result?.nodeEvidence[0]?.id).toBe('ev_n_reserve');
    expect(result?.incidentEdges.length).toBeGreaterThan(0);
    expect(result?.incidentEdges[0]?.evidence[0]?.origin).toBe('ast');
  });
});

describe('queryNeighborhood', () => {
  const a = node('n_a', 'A');
  const b = node('n_b', 'B');
  const c = node('n_c', 'C');
  const chain = snapshot(
    [a, b, c],
    [
      edge('e_ab', EdgeType.CALLS, a.id, b.id),
      edge('e_bc', EdgeType.CALLS, b.id, c.id),
      edge('e_ac_contains', EdgeType.CONTAINS, a.id, c.id),
    ],
  );

  it('returns direct and transitive outgoing reaches', () => {
    const result = queryNeighborhood(chain, a.id, {
      direction: 'outgoing',
      maxDepth: 5,
      edgeTypes: [EdgeType.CALLS],
    });
    expect(result?.direct.map((r) => r.node.id)).toEqual(['n_b']);
    expect(result?.transitive.map((r) => r.node.id)).toEqual(['n_c']);
    expect(result?.transitive[0]?.path.map((e) => e.id)).toEqual([
      'e_ab',
      'e_bc',
    ]);
    expect(result?.truncated).toBe(false);
  });

  it('returns incoming consumers', () => {
    const result = queryNeighborhood(chain, c.id, {
      direction: 'incoming',
      maxDepth: 5,
      edgeTypes: [EdgeType.CALLS],
    });
    expect(result?.direct.map((r) => r.node.id)).toEqual(['n_b']);
    expect(result?.transitive.map((r) => r.node.id)).toEqual(['n_a']);
  });

  it('excludes CONTAINS when not in the edge filter', () => {
    const result = queryNeighborhood(chain, a.id, {
      direction: 'outgoing',
      maxDepth: 1,
      edgeTypes: [EdgeType.CALLS],
    });
    expect(result?.direct.map((r) => r.node.id)).toEqual(['n_b']);
    expect(result?.direct.some((r) => r.node.id === 'n_c')).toBe(false);
  });

  it('sets truncated when maxDepth leaves unvisited neighbors', () => {
    const result = queryNeighborhood(chain, a.id, {
      direction: 'outgoing',
      maxDepth: 1,
      edgeTypes: [EdgeType.CALLS],
    });
    expect(result?.direct.map((r) => r.node.id)).toEqual(['n_b']);
    expect(result?.transitive).toEqual([]);
    expect(result?.truncated).toBe(true);
  });

  it('returns null for unknown seed', () => {
    expect(
      queryNeighborhood(chain, 'missing', {
        direction: 'outgoing',
        maxDepth: 2,
      }),
    ).toBeNull();
  });

  it('ignores edges whose far-end node is missing from the snapshot', () => {
    const ghost = snapshot(
      [a],
      [edge('e_ag', EdgeType.CALLS, a.id, 'ghost_target')],
    );
    const result = queryNeighborhood(ghost, a.id, {
      direction: 'outgoing',
      maxDepth: 2,
    });
    expect(result?.direct).toEqual([]);
    expect(result?.transitive).toEqual([]);
  });

  it('uses default maxDepth and marks incoming truncation', () => {
    const n0 = node('n0', 'N0');
    const n1 = node('n1', 'N1');
    const n2 = node('n2', 'N2');
    const shallow = snapshot(
      [n0, n1, n2],
      [
        edge('e01', EdgeType.CALLS, n0.id, n1.id),
        edge('e12', EdgeType.CALLS, n1.id, n2.id),
      ],
    );
    const result = queryNeighborhood(shallow, n2.id, {
      direction: 'incoming',
      maxDepth: 1,
    });
    expect(result?.truncated).toBe(true);
    expect(result?.direct.map((r) => r.node.id)).toEqual(['n1']);
  });

  it('sorts transitive reaches by depth then node id', () => {
    const hub = node('n_hub', 'Hub');
    const left = node('n_a', 'A');
    const right = node('n_b', 'B');
    const leafA = node('n_aa', 'AA');
    const leafB = node('n_ba', 'BA');
    const graph = snapshot(
      [hub, left, right, leafA, leafB],
      [
        edge('e_hl', EdgeType.CALLS, hub.id, left.id),
        edge('e_hr', EdgeType.CALLS, hub.id, right.id),
        edge('e_la', EdgeType.CALLS, left.id, leafA.id),
        edge('e_rb', EdgeType.CALLS, right.id, leafB.id),
      ],
    );
    const result = queryNeighborhood(graph, hub.id, {
      direction: 'outgoing',
      maxDepth: 3,
    });
    expect(result?.direct.map((r) => r.node.id).sort()).toEqual(['n_a', 'n_b']);
    expect(result?.transitive.map((r) => r.node.id)).toEqual([
      'n_aa',
      'n_ba',
    ]);
  });
});

describe('queryPath missing endpoints', () => {
  it('returns NO_PATH when an endpoint is absent', () => {
    const only = snapshot([node('n_only', 'Only')], []);
    expect(queryPath(only, 'n_only', 'missing')).toEqual({
      status: 'no_path',
      reason: 'NO_PATH',
    });
    expect(queryPath(only, 'missing', 'n_only')).toEqual({
      status: 'no_path',
      reason: 'NO_PATH',
    });
  });
});

describe('queryEvidence missing node', () => {
  it('returns null for unknown node ids', () => {
    expect(queryEvidence(mini, 'missing')).toBeNull();
  });
});

describe('sorting and neighbor ordering', () => {
  it('orders dependents by source node id then edge id', () => {
    const target = node('n_target', 'Target');
    const callerB = node('n_b', 'B');
    const callerA = node('n_a', 'A');
    const graph = snapshot(
      [target, callerB, callerA],
      [
        edge('e_call_z', EdgeType.CALLS, callerB.id, target.id),
        edge('e_call_a', EdgeType.CALLS, callerA.id, target.id),
        edge('e_call_a_dup', EdgeType.CALLS, callerA.id, target.id),
      ],
    );
    expect(queryDependents(graph, target.id).map((h) => h.edge.id)).toEqual([
      'e_call_a',
      'e_call_a_dup',
      'e_call_z',
    ]);
  });

  it('skips already visited nodes while expanding neighborhoods', () => {
    const a = node('n_a', 'A');
    const b = node('n_b', 'B');
    const cyclic = snapshot(
      [a, b],
      [
        edge('e_ab', EdgeType.CALLS, a.id, b.id),
        edge('e_ba', EdgeType.CALLS, b.id, a.id),
      ],
    );
    const result = queryNeighborhood(cyclic, a.id, {
      direction: 'outgoing',
      maxDepth: 5,
    });
    expect(result?.direct.map((r) => r.node.id)).toEqual(['n_b']);
    expect(result?.transitive).toEqual([]);
  });

  it('returns NO_PATH when depth is exhausted without frontier growth', () => {
    const n0 = node('n0', 'N0');
    const n1 = node('n1', 'N1');
    const n2 = node('n2', 'N2');
    const chain = snapshot(
      [n0, n1, n2],
      [edge('e01', EdgeType.CALLS, n0.id, n1.id)],
    );
    expect(queryPath(chain, n0.id, n2.id, { maxDepth: 1 })).toEqual({
      status: 'no_path',
      reason: 'NO_PATH',
    });
  });
});

describe('queryDependents with dangling edge', () => {
  it('skips incoming edges whose source node is not in the snapshot', () => {
    const target = node('n_target', 'Target');
    const dangling = snapshot(
      [target],
      [edge('e_dangle', EdgeType.CALLS, 'ghost', target.id)],
    );
    expect(queryDependents(dangling, target.id)).toEqual([]);
  });
});
