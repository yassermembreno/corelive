import { describe, expect, it } from 'vitest';

import { EdgeType, NodeType } from '@corelive/domain';

import {
  buildUnderstandingContext,
  formatUnderstandingEvidence,
} from '../src/context/understanding-context.js';

describe('understanding context', () => {
  it('builds context with defaults for optional fields', () => {
    const ctx = buildUnderstandingContext({
      symbol: {
        name: 'alpha',
        type: NodeType.FUNCTION,
        filePath: 'src/a.ts',
      },
      coverage: {
        truncated: false,
        maxDepth: 3,
        edgeTypesApplied: [EdgeType.CALLS],
      },
    });

    expect(ctx.sourceEvidence).toBeNull();
    expect(ctx.incoming.callers).toEqual([]);
    expect(ctx.incoming.moduleBindings).toEqual([]);
    expect(ctx.incoming.references).toEqual([]);
    expect(ctx.outgoing).toEqual({});
    expect(ctx.evidence).toEqual([]);
    expect(ctx.limitations).toEqual([]);
  });

  it('preserves provided incoming, outgoing, and evidence', () => {
    const reach = {
      nodeId: 'n1',
      name: 'beta',
      depth: 1,
      edgeType: EdgeType.CALLS,
      pathEdgeIds: [] as string[],
    };
    const ctx = buildUnderstandingContext({
      symbol: { name: 'gamma', type: 'FUNCTION', filePath: 'g.ts' },
      sourceEvidence: {
        status: 'unavailable',
        snapshotId: 'snap_u',
        reason: 'missing',
      },
      incoming: { callers: [reach] },
      outgoing: { imports: [reach] },
      evidence: [{ filePath: 'g.ts', location: 'L1' }],
      limitations: [{ code: 'TEST', message: 'note' }],
      coverage: {
        truncated: true,
        maxDepth: 1,
        edgeTypesApplied: [],
      },
    });

    expect(ctx.incoming.callers).toHaveLength(1);
    expect(ctx.outgoing.imports).toHaveLength(1);
    expect(ctx.sourceEvidence?.status).toBe('unavailable');
    expect(ctx.limitations[0]?.code).toBe('TEST');
  });

  it('formats deduped evidence lines', () => {
    const ctx = buildUnderstandingContext({
      symbol: { name: 'x', type: NodeType.FUNCTION, filePath: 'x.ts' },
      evidence: [
        { filePath: 'x.ts', location: 'L1', id: 'ev1' },
        { filePath: 'x.ts', location: 'L1', id: 'ev1-dup' },
        { origin: 'comment', id: 'ev2' },
      ],
      coverage: { truncated: false, maxDepth: 1, edgeTypesApplied: [] },
    });

    const lines = formatUnderstandingEvidence(ctx, true);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/x\.ts \(L1\)/);
    expect(lines[0]).toMatch(/ev1/);
  });
});