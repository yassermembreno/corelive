import { describe, expect, it } from 'vitest';

import { EdgeType, NodeType } from '@corelive/domain';

import type { AnalysisReport } from '../src/contracts/analysis-report.js';
import { presentReport } from '../src/present/report-presenter.js';
import { runAnalysis } from '../src/run-analysis.js';
import { silentAnalysisLogger } from '../src/logging.js';
import {
  explainFixtureSnapshot,
  InMemoryGraphRepository,
  makeNode,
  makeSnapshot,
} from './helpers/in-memory-repo.js';

function baseReport(
  overrides: Partial<AnalysisReport> = {},
): AnalysisReport {
  return {
    operation: 'impact',
    snapshotId: 'snap_explain',
    symbol: 'gamma',
    observed: {
      snapshotId: 'snap_explain',
      node: {
        id: 'n_c',
        name: 'gamma',
        type: NodeType.FUNCTION,
        filePath: 'src/gamma.ts',
        startLine: 1,
        endLine: 3,
      },
      rationale: null,
      localStructure: [],
      incidentRelations: [],
      evidence: [
        {
          id: 'ev_n_c',
          source: 'graphify',
          origin: 'ast',
          filePath: 'src/gamma.ts',
          location: 'L1',
          availability: 'valid',
        },
      ],
    },
    derived: {
      impact: {
        structuralConsumers: [
          {
            nodeId: 'n_b',
            name: 'beta',
            depth: 1,
            edgeType: EdgeType.CALLS,
            pathEdgeIds: ['e_bc'],
          },
          {
            nodeId: 'n_a',
            name: 'alpha',
            depth: 2,
            edgeType: EdgeType.CALLS,
            pathEdgeIds: ['e_ab', 'e_bc'],
          },
        ],
        moduleBindings: [
          {
            nodeId: 'n_a',
            name: 'alpha',
            depth: 1,
            edgeType: EdgeType.IMPORTS,
            pathEdgeIds: ['e_ac_imp'],
          },
        ],
        references: [
          {
            nodeId: 'n_alone',
            name: 'lonely',
            depth: 1,
            edgeType: EdgeType.REFERENCES,
            pathEdgeIds: ['e_ref'],
          },
        ],
        truncated: false,
        maxDepth: 3,
        direction: 'incoming',
        edgeTypesApplied: [
          EdgeType.CALLS,
          EdgeType.IMPORTS,
          EdgeType.REFERENCES,
        ],
      },
    },
    inferred: null,
    limitations: [
      {
        code: 'PATH_NOT_FAILURE',
        message:
          'A dependency path shows structural reachability, not a confirmed production failure.',
      },
      {
        code: 'CONTAINS_EXCLUDED',
        message: 'CONTAINS hierarchy edges are excluded from the impact walk.',
      },
    ],
    meta: { modelUsed: false, latencyMs: 1 },
    ...overrides,
  };
}

describe('presentReport', () => {
  it('renders impact in Spanish with translated relations', () => {
    const text = presentReport(baseReport(), {
      sourceEvidence: { status: 'not_requested' },
    });
    expect(text).toContain('Análisis de impacto: gamma');
    expect(text).toContain('función');
    expect(text).toContain('Ubicación: src/gamma.ts:1-3');
    expect(text).toContain('dependencia directa por llamada estructural');
    expect(text).toContain('dependencia indirecta por llamada estructural (profundidad 2)');
    expect(text).toContain('dependencia directa por importación');
    expect(text).toContain('mención directa');
    expect(text).toContain('Qué conviene revisar:');
    expect(text).toContain('No se ha demostrado un fallo de ejecución.');
    expect(text).not.toContain('n_c');
    expect(text).not.toMatch(/\bCALLS\b/);
    expect(text.toLowerCase()).not.toContain('will break production');
  });

  it('does not describe IMPORTS as a call', () => {
    const text = presentReport(baseReport());
    expect(text).toMatch(/importación/);
    const importLine = text
      .split('\n')
      .find((l) => l.includes('alpha') && l.includes('importación'));
    expect(importLine).toBeTruthy();
    expect(importLine).not.toMatch(/llamada/);
  });

  it('groups duplicate names at the same depth and relation', () => {
    const report = baseReport({
      derived: {
        impact: {
          structuralConsumers: [
            {
              nodeId: 'n1',
              name: 'index.js',
              depth: 3,
              edgeType: EdgeType.CALLS,
              pathEdgeIds: ['e1'],
            },
            {
              nodeId: 'n2',
              name: 'index.js',
              depth: 3,
              edgeType: EdgeType.CALLS,
              pathEdgeIds: ['e2'],
            },
          ],
          moduleBindings: [],
          references: [],
          truncated: true,
          maxDepth: 3,
          direction: 'incoming',
          edgeTypesApplied: [EdgeType.CALLS],
        },
      },
      limitations: [
        {
          code: 'NEIGHBORHOOD_TRUNCATED',
          message: 'Neighborhood walk hit maxDepth with unvisited neighbors remaining.',
        },
        {
          code: 'PATH_NOT_FAILURE',
          message: 'A dependency path shows structural reachability, not a confirmed production failure.',
        },
      ],
    });
    const text = presentReport(report);
    expect(text).toContain(
      '2 componentes llamados index.js: dependencia indirecta por llamada estructural (profundidad 3).',
    );
    expect(text).toContain('Análisis parcial: se alcanzó la profundidad máxima.');
  });

  it('handles empty graph relations without claiming real absence', () => {
    const report = baseReport({
      derived: {
        impact: {
          structuralConsumers: [],
          moduleBindings: [],
          references: [],
          truncated: false,
          maxDepth: 3,
          direction: 'incoming',
          edgeTypesApplied: [EdgeType.CALLS],
        },
      },
    });
    const text = presentReport(report);
    expect(text).toContain('No se identificaron consumidores en el grafo indexado.');
    expect(text).toContain(
      'no demuestra ausencia real de dependencias',
    );
  });

  it('shows brief inference warning without rejected payload', () => {
    const report = baseReport({
      inferred: null,
      limitations: [
        {
          code: 'INFERENCE_INVALID',
          message: 'Model said {"evil":"rejected payload here"}',
        },
        {
          code: 'PATH_NOT_FAILURE',
          message: 'path is not failure',
        },
      ],
      meta: { modelUsed: true, latencyMs: 10, promptVersion: 'v1' },
    });
    const text = presentReport(report);
    expect(text).toContain(
      'Interpretación del modelo no disponible; se muestran hechos del grafo.',
    );
    expect(text).not.toContain('rejected payload');
    expect(text).toContain('beta');
  });

  it('shows technical inference detail only in debug', () => {
    const report = baseReport({
      limitations: [
        {
          code: 'INFERENCE_TIMEOUT',
          message: 'Language model timed out',
        },
      ],
    });
    const text = presentReport(report, { debug: true });
    expect(text).toContain('INFERENCE_TIMEOUT');
    expect(text).toContain('Language model timed out');
    expect(text).toContain('Id: n_c');
  });

  it('renders explain callers, imports, and outgoing dependencies', async () => {
    const repo = new InMemoryGraphRepository(explainFixtureSnapshot());
    const result = await runAnalysis(
      { operation: 'explain', symbol: 'gamma', noModel: true },
      { graphRepository: repo, model: null, logger: silentAnalysisLogger },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const text = presentReport(result.value);
    expect(text).toContain('Explicación: gamma');
    expect(text).toContain('Quién llama a este componente:');
    expect(text).toContain('beta');
    expect(text).toContain('Quién importa este componente:');
    expect(text).toMatch(/alpha:.*importación/);
    expect(text).toContain('Quién menciona este componente:');
    expect(text).toContain('lonely');
  });

  it('omits hypotheses when inferred is null', () => {
    const text = presentReport(baseReport({ inferred: null }));
    expect(text).not.toContain('Interpretación (hipótesis):');
  });

  it('prints hypotheses only when present', () => {
    const text = presentReport(
      baseReport({
        inferred: {
          claims: [],
          responsibility: {
            kind: 'hypothesis',
            text: 'Coordina validación',
            evidenceRefs: ['ev_n_c'],
          },
          participation: null,
          behavior: null,
          motivation: null,
          consequences: [],
        },
      }),
    );
    expect(text).toContain('Interpretación (hipótesis):');
    expect(text).toContain('Coordina validación');
    expect(text).not.toContain('Hipótesis de responsabilidad:');
    const responsibilityMentions = text.split('Coordina validación').length - 1;
    expect(responsibilityMentions).toBe(1);
  });

  it('lists concrete review candidates instead of a generic recommendation', () => {
    const text = presentReport(baseReport());
    expect(text).toContain('Qué conviene revisar:');
    expect(text).toMatch(/beta \(llamada\)/);
    expect(text).toMatch(/alpha \(importación\)/);
    expect(text).not.toContain(
      'Los módulos anteriores podrían requerir revisión si cambia la interfaz',
    );
  });
});

describe('presentReport empty fixture', () => {
  it('handles a node with no incident edges', async () => {
    const alone = makeNode('n_x', 'solo', 'src/solo.ts');
    const repo = new InMemoryGraphRepository(makeSnapshot([alone], []));
    const result = await runAnalysis(
      { operation: 'impact', symbol: 'solo', noModel: true },
      { graphRepository: repo, logger: silentAnalysisLogger },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const text = presentReport(result.value);
    expect(text).toContain('No se identificaron consumidores');
  });
});
