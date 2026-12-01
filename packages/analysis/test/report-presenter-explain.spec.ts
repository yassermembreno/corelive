import { describe, expect, it } from 'vitest';

import { EdgeType, NodeType } from '@corelive/domain';

import type { AnalysisReport } from '../src/contracts/analysis-report.js';
import { presentReport } from '../src/present/report-presenter.js';

function explainReport(
  overrides: Partial<AnalysisReport> = {},
): AnalysisReport {
  return {
    operation: 'explain',
    snapshotId: 'snap',
    symbol: 'gamma',
    observed: {
      snapshotId: 'snap',
      node: {
        id: 'n_c',
        name: 'gamma',
        type: NodeType.FUNCTION,
        filePath: 'src/gamma.ts',
        startLine: 1,
      },
      rationale: 'Doc rationale text',
      localStructure: [],
      incidentRelations: [],
      evidence: [],
    },
    derived: {
      explain: {
        callers: [
          {
            nodeId: 'n_b',
            name: 'beta',
            depth: 1,
            edgeType: EdgeType.CALLS,
            pathEdgeIds: ['e1'],
          },
        ],
        moduleBindings: [
          {
            nodeId: 'n_a',
            name: 'alpha',
            depth: 1,
            edgeType: EdgeType.IMPORTS,
            pathEdgeIds: ['e2'],
          },
        ],
        references: [],
        outgoingByType: {
          IMPORTS: [
            {
              nodeId: 'n_x',
              name: 'util',
              depth: 1,
              edgeType: EdgeType.IMPORTS,
              pathEdgeIds: ['e3'],
            },
          ],
        },
        truncated: true,
        maxDepth: 2,
        edgeTypesApplied: [EdgeType.CALLS, EdgeType.IMPORTS],
      },
    },
    inferred: {
      claims: [],
      responsibility: {
        kind: 'hypothesis',
        text: 'Responsabilidad detallada',
        evidenceRefs: ['ev1'],
      },
      participation: {
        kind: 'hypothesis',
        text: 'Participa en normalización',
        evidenceRefs: ['ev1'],
      },
      behavior: {
        kind: 'hypothesis',
        text: 'Comportamiento con ramas',
        evidenceRefs: ['ev1'],
      },
      motivation: {
        kind: 'hypothesis',
        text: 'Motivación documentada',
        evidenceRefs: ['ev1'],
      },
      consequences: [
        {
          kind: 'hypothesis',
          text: 'Consecuencia de cambio',
          evidenceRefs: ['ev1'],
        },
      ],
    },
    limitations: [{ code: 'PATH_NOT_FAILURE', message: 'path' }],
    meta: { modelUsed: true, latencyMs: 3 },
    ...overrides,
  };
}

describe('presentReport explain branches', () => {
  it('renders explain summary, review list, and all hypothesis fields', () => {
    const text = presentReport(explainReport(), {
      sourceEvidence: {
        status: 'partial',
        filePath: 'src/gamma.ts',
        startLine: 1,
        reason: 'truncated excerpt',
      },
    });
    expect(text).toContain('Explicación: gamma');
    expect(text).toContain('llamador(es)');
    expect(text).toContain('truncó');
    expect(text).toContain('util (importación)');
    expect(text).toContain('Responsabilidad detallada');
    expect(text).toContain('Participación');
    expect(text).toContain('Comportamiento');
    expect(text).toContain('Motivación');
    expect(text).toContain('Consecuencia de cambio');
    expect(text).toContain('Evidencia de código parcial');
  });

  it('handles explain with no relations and unavailable source', () => {
    const text = presentReport(
      explainReport({
        derived: {
          explain: {
            callers: [],
            moduleBindings: [],
            references: [],
            outgoingByType: {},
            truncated: false,
            maxDepth: 1,
            edgeTypesApplied: [],
          },
        },
        inferred: null,
      }),
      {
        sourceEvidence: {
          status: 'unavailable',
          reason: 'missing repo',
        },
      },
    );
    expect(text).toContain('No hay relaciones conocidas');
    expect(text).toContain('no disponible: missing repo');
    expect(text).not.toContain('Interpretación (hipótesis):');
  });

  it('dedupes identical limitation phrases', () => {
    const text = presentReport(
      explainReport({
        limitations: [
          { code: 'PATH_NOT_FAILURE', message: 'a' },
          { code: 'PATH_NOT_FAILURE', message: 'b' },
        ],
      }),
      { sourceEvidence: { status: 'not_requested' } },
    );
    const count = text.split('No se ha demostrado un fallo de ejecución.').length - 1;
    expect(count).toBe(1);
    expect(text).toContain('No se recuperó código fuente');
  });
});