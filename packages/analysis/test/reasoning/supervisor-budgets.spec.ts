import { describe, expect, it } from 'vitest';

import { resolveLimits } from '../../src/contracts/limits.js';
import { silentAnalysisLogger } from '../../src/logging.js';
import {
  CodeSpecialist,
  DependencySpecialist,
  DeterministicPlanningStrategy,
  EvidenceReviewer,
  ReasoningSupervisor,
  SpecialistRegistry,
  createReasoningContext,
  publishableEntries,
} from '../../src/reasoning/index.js';
import type { LanguageModel } from '../../src/specialist/language-model.js';
import { buildSeedFromFixture } from '../helpers/reasoning-fixture.js';

function registryWith(model: LanguageModel | null): SpecialistRegistry {
  const registry = new SpecialistRegistry();
  registry.register(new DependencySpecialist());
  registry.register(new CodeSpecialist(model));
  registry.register(new EvidenceReviewer());
  return registry;
}

function goodJson(evidenceId: string) {
  return JSON.stringify({
    claims: [],
    responsibility: {
      kind: 'hypothesis',
      text: 'Normaliza la entrada x devolviendo x cuando es truthy y 0 en caso contrario con ramas claras.',
      evidenceRefs: [evidenceId],
    },
    participation: null,
    behavior: {
      kind: 'hypothesis',
      text: 'Si x es truthy retorna x; en caso contrario retorna 0 según la rama else observable.',
      evidenceRefs: [evidenceId],
    },
    motivation: null,
    consequences: [],
  });
}

describe('T5 supervisor budgets and scheduling', () => {
  it('never co-schedules reviewer with a dependent revise', () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture();
    const ctx = createReasoningContext({
      executionId: 'budget-co',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits({ maxModelCalls: 6, maxReviewRounds: 2 }),
    });
    // Seed a RevisionRequested finding so planner can emit revise
    ctx.getMutable().hypotheses.push({
      findingId: 'code-behavior',
      finding: {
        kind: 'hypothesis',
        id: 'code-behavior',
        field: 'behavior',
        text: 'Texto a revisar con suficiente longitud observable.',
        evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
        epistemicStatus: 'hypothesis',
      },
      status: 'RevisionRequested',
      specialistId: 'code',
      contributionId: 'c0',
      history: [{ status: 'RevisionRequested', atVersion: 0 }],
      reviewRounds: 1,
      reviewFeedback: 'Corrige la confusion entrada/retorno',
    });
    // Mark proposing waves done
    ctx.getMutable().executionState.specialists.push(
      {
        specialistId: 'dependency',
        taskId: 'dep',
        status: 'completed',
        modelCalls: 0,
        estimatedTokens: 0,
        latencyMs: 1,
      },
      {
        specialistId: 'code',
        taskId: 'code',
        status: 'completed',
        modelCalls: 1,
        estimatedTokens: 10,
        latencyMs: 1,
      },
    );

    const plan = new DeterministicPlanningStrategy().plan({
      operation: 'explain',
      noModel: false,
      context: ctx.view(),
      availableCapabilities: ['dependency', 'code', 'evidence_review'],
      limits: resolveLimits({ maxModelCalls: 6, maxReviewRounds: 2 }),
    });

    const kinds = plan.tasks.map((t) => t.kind);
    const hasRevise = kinds.includes('revise_finding');
    const hasReview = kinds.includes('review_evidence');
    expect(hasRevise && hasReview).toBe(false);
  });

  it.each([0, 1, 2, 6])(
    'terminates finitely with maxModelCalls=%i and never publishes pending',
    async (maxCalls) => {
      const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture();
      const ev = seed.authorizedIds.evidenceIds[0]!;
      let calls = 0;
      const model: LanguageModel = {
        async complete() {
          calls += 1;
          return {
            text: goodJson(ev),
            model: 'fake',
            latencyMs: 1,
            promptTokens: 10,
            completionTokens: 20,
          };
        },
      };
      const limits = resolveLimits({
        maxModelCalls: maxCalls,
        maxReviewRounds: 2,
      });
      const context = createReasoningContext({
        executionId: `budget-${maxCalls}`,
        snapshotId: 'snap_explain',
        observedFacts,
        evidenceRegistry,
        analysisSeed: seed,
        budget: limits,
      });
      const supervisor = new ReasoningSupervisor();
      const result = await supervisor.run({
        operation: 'explain',
        noModel: maxCalls === 0,
        context,
        registry: registryWith(maxCalls === 0 ? null : model),
        limits,
        logger: silentAnalysisLogger,
      });

      expect(result.context.view().executionState.budget.modelCallsUsed).toBeLessThanOrEqual(
        Math.max(maxCalls, 0),
      );
      expect(result.finishReason).toBeTruthy();

      const pending = result.context
        .view()
        .hypotheses.filter(
          (h) =>
            h.status === 'Proposed' ||
            h.status === 'Revised' ||
            h.status === 'UnderReview' ||
            h.status === 'RevisionRequested',
        );
      // Pending findings must not be in publishable set
      expect(publishableEntries(pending)).toHaveLength(0);
      // All publishable are Accepted
      for (const e of publishableEntries(result.context.view().hypotheses)) {
        expect(e.status).toBe('Accepted');
      }
      if (maxCalls === 0) {
        expect(calls).toBe(0);
      }
    },
  );

  it('counts model calls even when merge fails (unchanged revision)', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture();
    const ev = seed.authorizedIds.evidenceIds[0]!;
    const badText =
      'Si x es truthy retorna x; en caso contrario retorna 0 según la rama else observable.';
    // Pre-seed RevisionRequested with same text the model will emit
    const limits = resolveLimits({ maxModelCalls: 4, maxReviewRounds: 2 });
    const context = createReasoningContext({
      executionId: 'budget-merge-fail',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: limits,
    });
    context.getMutable().hypotheses.push({
      findingId: 'code-behavior',
      finding: {
        kind: 'hypothesis',
        id: 'code-behavior',
        field: 'behavior',
        text: badText,
        evidenceRefs: [ev],
        epistemicStatus: 'hypothesis',
      },
      status: 'RevisionRequested',
      specialistId: 'code',
      contributionId: 'c0',
      history: [{ status: 'RevisionRequested', atVersion: 0 }],
      reviewRounds: 1,
      reviewFeedback: 'Cambia el texto',
    });
    context.getMutable().executionState.specialists.push(
      {
        specialistId: 'dependency',
        taskId: 'dep',
        status: 'completed',
        modelCalls: 0,
        estimatedTokens: 0,
        latencyMs: 1,
      },
      {
        specialistId: 'code',
        taskId: 'code',
        status: 'completed',
        modelCalls: 1,
        estimatedTokens: 10,
        latencyMs: 1,
      },
    );
    // Bump so proposing waves look done
    context.getMutable().claims.push({
      findingId: 'rel-seed',
      finding: {
        kind: 'relation',
        id: 'rel-seed',
        subjectId: observedFacts.nodeId,
        predicate: 'CALLS',
        objectId: observedFacts.nodeId,
        evidenceRefs: [ev],
        epistemicStatus: 'fact',
      },
      status: 'Accepted',
      specialistId: 'dependency',
      contributionId: 'c-rel',
      history: [{ status: 'Accepted', atVersion: 0 }],
      reviewRounds: 0,
    });

    let calls = 0;
    const model: LanguageModel = {
      async complete() {
        calls += 1;
        return {
          text: JSON.stringify({
            behavior: {
              kind: 'hypothesis',
              text: badText,
              evidenceRefs: [ev],
            },
          }),
          model: 'fake',
          latencyMs: 1,
          promptTokens: 5,
          completionTokens: 5,
        };
      },
    };

    const supervisor = new ReasoningSupervisor();
    const result = await supervisor.run({
      operation: 'explain',
      noModel: false,
      context,
      registry: registryWith(model),
      limits,
      logger: silentAnalysisLogger,
    });

    if (calls > 0) {
      expect(
        result.context.view().executionState.budget.modelCallsUsed,
      ).toBeGreaterThanOrEqual(calls);
    }
    expect(result.finishReason).toBeTruthy();
  });

  it('handles specialist timeout without infinite loop', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture();
    const model: LanguageModel = {
      async complete() {
        const { LanguageModelTimeoutError } = await import(
          '../../src/specialist/language-model.js'
        );
        throw new LanguageModelTimeoutError('timed out');
      },
    };
    const limits = resolveLimits({ maxModelCalls: 3, maxReviewRounds: 1 });
    const context = createReasoningContext({
      executionId: 'budget-timeout',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: limits,
    });
    const supervisor = new ReasoningSupervisor();
    const result = await supervisor.run({
      operation: 'explain',
      noModel: false,
      context,
      registry: registryWith(model),
      limits,
      logger: silentAnalysisLogger,
    });
    expect(result.finishReason).toBeTruthy();
    expect(publishableEntries(result.context.view().hypotheses)).toEqual(
      expect.not.arrayContaining([
        expect.objectContaining({ status: 'Proposed' }),
      ]),
    );
  });

  it('empty revise does not replace the prior RevisionRequested finding as Accepted', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture();
    const ev = seed.authorizedIds.evidenceIds[0]!;
    const limits = resolveLimits({ maxModelCalls: 4, maxReviewRounds: 2 });
    const context = createReasoningContext({
      executionId: 'budget-empty-revise',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: limits,
    });
    context.getMutable().hypotheses.push({
      findingId: 'code-behavior',
      finding: {
        kind: 'hypothesis',
        id: 'code-behavior',
        field: 'behavior',
        text: 'Hallazgo previo pendiente de revision con texto suficiente.',
        evidenceRefs: [ev],
        epistemicStatus: 'hypothesis',
      },
      status: 'RevisionRequested',
      specialistId: 'code',
      contributionId: 'c0',
      history: [{ status: 'RevisionRequested', atVersion: 0 }],
      reviewRounds: 1,
      reviewFeedback: 'Corrige',
    });
    context.getMutable().executionState.specialists.push(
      {
        specialistId: 'dependency',
        taskId: 'dep',
        status: 'completed',
        modelCalls: 0,
        estimatedTokens: 0,
        latencyMs: 1,
      },
      {
        specialistId: 'code',
        taskId: 'code',
        status: 'completed',
        modelCalls: 1,
        estimatedTokens: 10,
        latencyMs: 1,
      },
    );

    const model: LanguageModel = {
      async complete() {
        return {
          text: JSON.stringify({}),
          model: 'fake',
          latencyMs: 1,
          promptTokens: 1,
          completionTokens: 1,
        };
      },
    };

    const supervisor = new ReasoningSupervisor();
    const result = await supervisor.run({
      operation: 'explain',
      noModel: false,
      context,
      registry: registryWith(model),
      limits,
      logger: silentAnalysisLogger,
    });

    const accepted = publishableEntries(result.context.view().hypotheses).filter(
      (e) =>
        e.finding.kind === 'hypothesis' &&
        e.finding.field === 'behavior' &&
        e.finding.text.includes('Hallazgo previo'),
    );
    expect(accepted).toHaveLength(0);
  });
});
