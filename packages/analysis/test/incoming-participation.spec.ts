import { describe, expect, it } from 'vitest';

import { EdgeType } from '@corelive/domain';

import { DEFAULT_ANALYSIS_EDGE_TYPES } from '../src/edge-semantics.js';
import { DependencyTool } from '../src/tools/dependency-tool.js';
import { queryIncomingByRole } from '../src/tools/incoming-participation.js';
import { explainFixtureSnapshot } from './helpers/in-memory-repo.js';

describe('queryIncomingByRole', () => {
  it('partitions incoming neighbors by edge role', () => {
    const snapshot = explainFixtureSnapshot();
    const gamma = snapshot.nodes.find((n) => n.name === 'gamma')!;
    const participation = queryIncomingByRole(
      snapshot,
      gamma.id,
      3,
      [...DEFAULT_ANALYSIS_EDGE_TYPES, EdgeType.CONTAINS],
      new DependencyTool(),
    );

    expect(participation.callers.length).toBeGreaterThan(0);
    expect(participation.structuralConsumers.length).toBe(
      participation.callers.length,
    );
    expect(participation.moduleBindings.length).toBeGreaterThan(0);
    expect(participation.references.length).toBeGreaterThan(0);
    expect(participation.edgeTypesApplied).not.toContain(EdgeType.CONTAINS);
  });

  it('returns empty buckets when neighborhood walk fails', () => {
    const snap = explainFixtureSnapshot();
    const participation = queryIncomingByRole(
      snap,
      'missing-node-id',
      2,
      [EdgeType.CALLS],
      new DependencyTool(),
    );
    expect(participation.callers).toEqual([]);
    expect(participation.structuralConsumers).toEqual([]);
    expect(participation.truncated).toBe(false);
  });
});