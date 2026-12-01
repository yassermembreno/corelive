import { describe, expect, it } from 'vitest';

import { EdgeType } from '@corelive/domain';

import {
  DEFAULT_ANALYSIS_EDGE_TYPES,
  describeEdgeSemantics,
  edgeRole,
} from '../src/edge-semantics.js';

describe('edge semantics', () => {
  it('exposes default walk edge types without CONTAINS', () => {
    expect(DEFAULT_ANALYSIS_EDGE_TYPES).toContain(EdgeType.CALLS);
    expect(DEFAULT_ANALYSIS_EDGE_TYPES).not.toContain(EdgeType.CONTAINS);
  });

  it('maps known edge types to roles', () => {
    expect(edgeRole(EdgeType.CALLS)).toBe('structural_consumer');
    expect(edgeRole(EdgeType.IMPORTS)).toBe('module_binding');
    expect(edgeRole(EdgeType.REFERENCES)).toBe('reference');
    expect(edgeRole(EdgeType.CONTAINS)).toBe('hierarchy');
    expect(edgeRole(EdgeType.RELATED_TO)).toBe('unclassified');
    expect(edgeRole('UNKNOWN' as EdgeType)).toBe('unclassified');
  });

  it('describes semantics for each edge type', () => {
    expect(describeEdgeSemantics(EdgeType.CALLS)).toMatch(/Caller invokes/);
    expect(describeEdgeSemantics(EdgeType.IMPORTS)).toMatch(/Module binds/);
    expect(describeEdgeSemantics(EdgeType.REFERENCES)).toMatch(/Mention/);
    expect(describeEdgeSemantics(EdgeType.CONTAINS)).toMatch(/Hierarchy/);
    expect(describeEdgeSemantics(EdgeType.RELATED_TO)).toMatch(/Unmapped/);
    expect(describeEdgeSemantics('CUSTOM' as EdgeType)).toMatch(
      /not part of the default/,
    );
  });
});