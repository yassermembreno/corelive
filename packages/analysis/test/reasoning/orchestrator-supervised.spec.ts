import { describe, expect, it } from 'vitest';

import { AnalysisReportSchema } from '../../src/contracts/analysis-report.js';
import { silentAnalysisLogger } from '../../src/logging.js';
import { runAnalysis } from '../../src/run-analysis.js';
import type { LanguageModel } from '../../src/specialist/language-model.js';
import {
  explainFixtureSnapshot,
  InMemoryGraphRepository,
} from '../helpers/in-memory-repo.js';

describe('orchestrator supervised path', () => {
  const repo = new InMemoryGraphRepository(explainFixtureSnapshot());

  it('preserves AnalysisReport compatibility for explain with a fake model', async () => {
    const model: LanguageModel = {
      async complete() {
        return {
          text: JSON.stringify({
            claims: [],
            responsibility: {
              kind: 'hypothesis',
              text: 'gamma transforms input',
              evidenceRefs: ['ev_n_c'],
            },
            participation: null,
            behavior: {
              kind: 'hypothesis',
              text: 'returns value based on conditions',
              evidenceRefs: ['ev_n_c'],
            },
            motivation: null,
            consequences: [],
          }),
          model: 'fake',
          latencyMs: 2,
          promptTokens: 5,
          completionTokens: 8,
        };
      },
    };

    const result = await runAnalysis(
      { operation: 'explain', symbol: 'gamma', noModel: false },
      {
        graphRepository: repo,
        model,
        logger: silentAnalysisLogger,
        reasoning: 'supervised',
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(AnalysisReportSchema.safeParse(result.value).success).toBe(true);
    expect(result.value.observed.node.name).toBe('gamma');
    expect(result.value.inferred).not.toBeNull();
    expect(result.value.inferred?.claims.length).toBeGreaterThan(0);
    expect(result.reasoning?.executionId).toBeTruthy();
    expect(result.reasoning?.acceptedClaims).toBeGreaterThan(0);
  });

  it('noModel supervised path leaves inferred null', async () => {
    const result = await runAnalysis(
      { operation: 'explain', symbol: 'gamma', noModel: true },
      {
        graphRepository: repo,
        model: null,
        logger: silentAnalysisLogger,
        reasoning: 'supervised',
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.inferred).toBeNull();
    expect(result.value.meta.modelUsed).toBe(false);
  });

  it('impact supervised path remains schema-valid when model fails softly', async () => {
    const model: LanguageModel = {
      async complete() {
        return {
          text: 'not-json',
          model: 'fake',
          latencyMs: 1,
        };
      },
    };
    const result = await runAnalysis(
      { operation: 'impact', symbol: 'gamma', noModel: false },
      {
        graphRepository: repo,
        model,
        logger: silentAnalysisLogger,
        reasoning: 'supervised',
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(AnalysisReportSchema.safeParse(result.value).success).toBe(true);
    expect(result.value.derived.impact).toBeDefined();
  });
});
