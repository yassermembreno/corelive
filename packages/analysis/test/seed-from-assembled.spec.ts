import { describe, expect, it } from 'vitest';

import { resolveLimits } from '../src/contracts/limits.js';
import { assembleContext } from '../src/context/context-assembler.js';
import { seedReasoningContext } from '../src/reasoning/seed-from-assembled.js';
import { runAnalysis } from '../src/run-analysis.js';
import { silentAnalysisLogger } from '../src/logging.js';
import {
  explainFixtureSnapshot,
  InMemoryGraphRepository,
} from './helpers/in-memory-repo.js';

describe('seedReasoningContext', () => {
  it('builds explain and impact seeds from assembled context', async () => {
    const repo = new InMemoryGraphRepository(explainFixtureSnapshot());
    const limits = resolveLimits();

    const explain = await runAnalysis(
      { operation: 'explain', symbol: 'gamma', noModel: true },
      { graphRepository: repo, logger: silentAnalysisLogger },
    );
    expect(explain.ok).toBe(true);
    if (!explain.ok) return;

    const explainAssembled = assembleContext(
      explain.value.observed,
      explain.value.derived,
      limits,
    );
    const explainCtx = seedReasoningContext({
      snapshotId: explain.value.snapshotId,
      assembled: explainAssembled,
      limits,
      executionId: 'seed-explain',
    });
    expect(explainCtx.view().analysisSeed?.operation).toBe('explain');
    expect(explainCtx.view().analysisSeed?.symbol).toBe('gamma');
    expect(explainCtx.view().observedFacts.relations.length).toBeGreaterThan(0);

    const impact = await runAnalysis(
      { operation: 'impact', symbol: 'gamma', noModel: true },
      { graphRepository: repo, logger: silentAnalysisLogger },
    );
    expect(impact.ok).toBe(true);
    if (!impact.ok) return;

    const impactAssembled = assembleContext(
      impact.value.observed,
      impact.value.derived,
      limits,
      {
        filePath: 'src/gamma.ts',
        startLine: 1,
        endLine: 2,
        status: 'verified',
        content: 'export function gamma() { return 1; }',
      },
    );
    const impactCtx = seedReasoningContext({
      snapshotId: impact.value.snapshotId,
      assembled: impactAssembled,
      limits,
    });
    expect(impactCtx.view().analysisSeed?.operation).toBe('impact');
    expect(impactCtx.view().analysisSeed?.untrustedSource?.content).toMatch(
      /export function gamma/,
    );
  });
});