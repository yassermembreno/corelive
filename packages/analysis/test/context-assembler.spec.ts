import { describe, expect, it } from 'vitest';

import { EdgeType, NodeType } from '@corelive/domain';

import { resolveLimits } from '../src/contracts/limits.js';
import { assembleContext } from '../src/context/context-assembler.js';

describe('assembleContext limiting', () => {
  const observed = {
    snapshotId: 'snap',
    node: {
      id: 'n1',
      name: 'gamma',
      type: NodeType.FUNCTION,
      filePath: 'src/g.ts',
      startLine: 1,
      endLine: 2,
    },
    rationale: null,
    localStructure: [],
    incidentRelations: [],
    evidence: Array.from({ length: 5 }, (_, i) => ({
      id: `ev${i}`,
      source: 'graphify',
      origin: 'ast',
      filePath: 'src/g.ts',
      location: `L${i + 1}`,
      availability: 'valid' as const,
    })),
  };

  it('trims explain derived neighborhoods to limits', () => {
    const reaches = Array.from({ length: 5 }, (_, i) => ({
      nodeId: `n${i}`,
      name: `c${i}`,
      depth: 1,
      edgeType: EdgeType.CALLS,
      pathEdgeIds: [`e${i}`],
    }));
    const context = assembleContext(
      observed,
      {
        explain: {
          callers: reaches,
          moduleBindings: reaches,
          references: reaches,
          outgoingByType: { CALLS: reaches },
          truncated: false,
          maxDepth: 2,
          edgeTypesApplied: [EdgeType.CALLS],
        },
      },
      resolveLimits({ maxNodes: 2, maxEvidenceItems: 2 }),
    );
    expect(context.observed.evidence).toHaveLength(2);
    expect(context.derived.explain?.callers).toHaveLength(2);
    expect(context.derived.explain?.outgoingByType.CALLS).toHaveLength(2);
  });

  it('trims impact derived neighborhoods to limits', () => {
    const reaches = Array.from({ length: 4 }, (_, i) => ({
      nodeId: `n${i}`,
      name: `c${i}`,
      depth: 1,
      edgeType: EdgeType.IMPORTS,
      pathEdgeIds: [`e${i}`],
    }));
    const context = assembleContext(
      observed,
      {
        impact: {
          structuralConsumers: reaches,
          moduleBindings: reaches,
          references: reaches,
          truncated: true,
          maxDepth: 2,
          direction: 'incoming',
          edgeTypesApplied: [EdgeType.IMPORTS],
        },
      },
      resolveLimits({ maxNodes: 1 }),
    );
    expect(context.derived.impact?.structuralConsumers).toHaveLength(1);
    expect(context.derived.impact?.moduleBindings).toHaveLength(1);
  });
});