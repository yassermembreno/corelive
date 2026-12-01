import { describe, expect, it } from 'vitest';

import { EdgeType, NodeType } from '@corelive/domain';

import type { AnalysisReport } from '../src/contracts/analysis-report.js';
import { presentReport } from '../src/present/report-presenter.js';

describe('presentReport edge type labels', () => {
  it('labels CONTAINS and unknown edge types in review sections', () => {
    const report: AnalysisReport = {
      operation: 'impact',
      snapshotId: 'snap',
      symbol: 'gamma',
      observed: {
        snapshotId: 'snap',
        node: {
          id: 'n_c',
          name: 'gamma',
          type: NodeType.FUNCTION,
          filePath: 'src/gamma.ts',
        },
        rationale: null,
        localStructure: [],
        incidentRelations: [],
        evidence: [],
      },
      derived: {
        impact: {
          structuralConsumers: [
            {
              nodeId: 'n1',
              name: 'child',
              depth: 1,
              edgeType: EdgeType.CONTAINS,
              pathEdgeIds: ['e1'],
            },
          ],
          moduleBindings: [
            {
              nodeId: 'n2',
              name: 'custom',
              depth: 1,
              edgeType: 'CUSTOM_EDGE' as EdgeType,
              pathEdgeIds: ['e2'],
            },
          ],
          references: [],
          truncated: false,
          maxDepth: 1,
          direction: 'incoming',
          edgeTypesApplied: [],
        },
      },
      inferred: null,
      limitations: [],
      meta: { modelUsed: false, latencyMs: 1 },
    };

    const text = presentReport(report);
    expect(text).toMatch(/child \(contención\)/);
    expect(text).toMatch(/custom \(CUSTOM_EDGE\)/);
  });
});