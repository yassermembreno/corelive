import { describe, expect, it } from 'vitest';

import { NodeType } from '@corelive/domain';

import type { AnalysisReport } from '../src/contracts/analysis-report.js';
import { presentReport } from '../src/present/report-presenter.js';

function reportWithLimitations(
  codes: Array<{ code: string; message: string }>,
  debug = false,
): string {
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
        startLine: 1,
        endLine: 2,
      },
      rationale: null,
      localStructure: [],
      incidentRelations: [],
      evidence: [],
    },
    derived: {
      impact: {
        structuralConsumers: [],
        moduleBindings: [],
        references: [],
        truncated: false,
        maxDepth: 3,
        direction: 'incoming',
        edgeTypesApplied: [],
      },
    },
    inferred: null,
    limitations: codes,
    meta: { modelUsed: false, latencyMs: 1 },
  };
  return presentReport(report, {
    debug,
    sourceEvidence: {
      status: 'verified',
      filePath: 'src/gamma.ts',
      startLine: 1,
      endLine: 2,
      snapshotId: 'snap',
    },
  });
}

describe('presentReport limitation phrases', () => {
  const codes = [
    { code: 'RATIONALE_ABSENT', message: 'no rationale' },
    { code: 'CONTAINS_INCLUDED', message: 'contains on' },
    { code: 'TEST_EVIDENCE_UNAVAILABLE', message: 'no tests' },
    { code: 'EXECUTION_TIMEOUT', message: 'timeout' },
    { code: 'BUDGET_EXHAUSTED', message: 'budget' },
    { code: 'SPECIALIST_FAILED', message: 'dep failed' },
    { code: 'MERGE_REJECTED', message: 'merge mismatch' },
    { code: 'PENDING_REVIEW', message: 'pending' },
    { code: 'REVIEW_UNRESOLVED', message: 'unresolved' },
    { code: 'CODE_SPECIALIST', message: 'code empty' },
    { code: 'IMPACT_SPECIALIST', message: 'impact empty' },
    { code: 'CUSTOM_CODE', message: 'limitación en español' },
    { code: 'CUSTOM_EN', message: 'Technical failure without accented chars' },
  ];

  it('renders user-facing limitation phrases', () => {
    const text = reportWithLimitations(codes);
    expect(text).toMatch(/justificación documental/);
    expect(text).toMatch(/contención jerárquica a petición/);
    expect(text).toMatch(/evidencia de pruebas/);
    expect(text).toMatch(/agotó el tiempo disponible/);
    expect(text).toMatch(/presupuesto de llamadas/);
    expect(text).toMatch(/Un especialista falló/);
    expect(text).toMatch(/rechazó una contribución incompatible/);
    expect(text).toMatch(/sin revisar/);
    expect(text).toMatch(/agotaron rondas de revisión/);
    expect(text).toMatch(/no aportó hipótesis válidas/);
    expect(text).toContain('limitación en español');
    expect(text).toMatch(/Limitación técnica \(CUSTOM_EN\)/);
  });

  it('shows debug detail for specialist and inference limitations', () => {
    const text = reportWithLimitations(
      [
        { code: 'SPECIALIST_FAILED', message: 'dependency boom' },
        { code: 'INFERENCE_ERROR', message: 'model boom' },
        { code: 'CODE_SPECIALIST', message: 'details' },
      ],
      true,
    );
    expect(text).toContain('dependency boom');
    expect(text).toContain('INFERENCE_ERROR');
    expect(text).toContain('[CODE_SPECIALIST]');
  });
});