import { describe, expect, it } from 'vitest';

import { resolveLimits } from '../src/contracts/limits.js';
import { silentAnalysisLogger } from '../src/logging.js';
import {
  DependencySpecialist,
  EvidenceReviewer,
  ReasoningSupervisor,
  SpecialistRegistry,
} from '../src/reasoning/index.js';
import { createReasoningContext } from '../src/reasoning/shared-reasoning-context.js';
import type { Specialist } from '../src/reasoning/specialist-registry.js';
import { buildSeedFromFixture } from './helpers/reasoning-fixture.js';

describe('ReasoningSupervisor branch coverage', () => {
  it('records merge rejections from invalid specialist output', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture();
    const context = createReasoningContext({
      executionId: 'sup-merge-reject',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });

    const badCode: Specialist = {
      id: 'code',
      capabilities: ['code'],
      canHandle: (task) => task.kind === 'analyze_code',
      async execute() {
        return {
          contributionId: 'bad-contrib',
          specialistId: 'code',
          snapshotId: context.snapshotId,
          basedOnVersion: context.contextVersion,
          findings: [
            {
              kind: 'hypothesis',
              id: 'bad-h',
              field: 'behavior',
              text: 'Describe ramas y retornos observables con parámetros heterogéneos.',
              evidenceRefs: ['ev_not_registered'],
              epistemicStatus: 'hypothesis',
            },
          ],
          evidenceRefs: [],
          openQuestions: [],
          limitations: [],
          execution: {
            status: 'ok',
            latencyMs: 1,
            modelCalls: 1,
            estimatedTokens: 3,
          },
        };
      },
    };

    const registry = new SpecialistRegistry();
    registry.register(new DependencySpecialist());
    registry.register(badCode);
    registry.register(new EvidenceReviewer());

    const result = await new ReasoningSupervisor().run({
      operation: 'explain',
      noModel: false,
      context,
      registry,
      limits: resolveLimits(),
      logger: silentAnalysisLogger,
    });

    expect(
      result.limitations.some((l) => l.code === 'MERGE_REJECTED'),
    ).toBe(true);
    // MERGE_REJECTED must still charge initiated LLM calls.
    expect(result.modelCalls).toBeGreaterThanOrEqual(1);
    expect(
      context.getMutable().executionState.budget.modelCallsUsed,
    ).toBeGreaterThanOrEqual(1);
  });

  it('records specialist failures without aborting execution', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture();
    const context = createReasoningContext({
      executionId: 'sup-fail',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });

    const failingDep: Specialist = {
      id: 'dependency',
      capabilities: ['dependency'],
      canHandle: (task) => task.kind === 'analyze_dependencies',
      async execute() {
        throw new Error('dependency exploded');
      },
    };

    const registry = new SpecialistRegistry();
    registry.register(failingDep);
    registry.register(new EvidenceReviewer());

    const result = await new ReasoningSupervisor().run({
      operation: 'explain',
      noModel: true,
      context,
      registry,
      limits: resolveLimits(),
      logger: silentAnalysisLogger,
    });

    expect(
      context.view().executionState.specialists.some((s) => s.status === 'failed'),
    ).toBe(true);
    expect(result.finishReason).toBeDefined();
  });
});