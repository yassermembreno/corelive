import { describe, expect, it } from 'vitest';

import { resolveLimits } from '../src/contracts/limits.js';
import {
  DeterministicPlanningStrategy,
  defaultCandidatesFor,
  taskIdempotencyKey,
} from '../src/reasoning/execution-policy.js';
import { createReasoningContext } from '../src/reasoning/shared-reasoning-context.js';
import { buildSeedFromFixture } from './helpers/reasoning-fixture.js';

describe('execution policy branches', () => {
  it('exposes default candidate sets', () => {
    expect(defaultCandidatesFor('query')).toEqual([]);
    expect(defaultCandidatesFor('explain')).toContain('dependency');
    expect(defaultCandidatesFor('impact')).toContain('impact');
  });

  it('returns review_rounds_exhausted and pending_review', () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const context = createReasoningContext({
      executionId: 'plan-branches',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits({ maxReviewRounds: 1 }),
    });
    const strategy = new DeterministicPlanningStrategy();

    context.getMutable().executionState.specialists.push(
      {
        specialistId: 'dependency',
        taskId: 'dep-initial',
        status: 'completed',
        modelCalls: 0,
        estimatedTokens: 0,
        latencyMs: 1,
      },
      {
        specialistId: 'code',
        taskId: 'code-initial',
        status: 'failed',
        modelCalls: 1,
        estimatedTokens: 10,
        latencyMs: 2,
        error: 'failed',
      },
    );

    context.getMutable().hypotheses.push({
      findingId: 'revise-me',
      finding: {
        kind: 'hypothesis',
        id: 'revise-me',
        field: 'behavior',
        text: 'Hipótesis con suficiente detalle para revisión.',
        evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
        epistemicStatus: 'hypothesis',
      },
      status: 'RevisionRequested',
      specialistId: 'code',
      contributionId: 'c1',
      history: [{ status: 'RevisionRequested', atVersion: 2 }],
      reviewRounds: 1,
      reviewFeedback: 'añade ramas',
    });

    context.getMutable().executionState.specialists.push({
      specialistId: 'code',
      taskId: 'revise-revise-me-r1',
      status: 'completed',
      modelCalls: 1,
      estimatedTokens: 5,
      latencyMs: 2,
    });
    const exhausted = strategy.plan({
      operation: 'explain',
      noModel: false,
      context: context.view(),
      availableCapabilities: ['dependency', 'code', 'evidence_review'],
      limits: resolveLimits({ maxReviewRounds: 1 }),
    });
    expect(exhausted.reason).toBe('review_rounds_exhausted');

    context.getMutable().hypotheses[0]!.reviewRounds = 0;
    context.getMutable().hypotheses[0]!.status = 'Proposed';
    context.getMutable().reviewedContextVersion = 5;
    const pending = strategy.plan({
      operation: 'explain',
      noModel: true,
      context: context.view(),
      availableCapabilities: ['dependency', 'code', 'evidence_review'],
      limits: resolveLimits(),
    });
    expect(['pending_review', 'no_runnable_tasks', 'complete']).toContain(
      pending.reason,
    );
  });

  it('schedules impact after dependency success and handles token budget', () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture('impact');
    const context = createReasoningContext({
      executionId: 'plan-impact',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: { ...seed, operation: 'impact' },
      budget: resolveLimits(),
    });
    const strategy = new DeterministicPlanningStrategy();

    context.getMutable().executionState.specialists.push({
      specialistId: 'dependency',
      taskId: 'dep-initial',
      status: 'completed',
      modelCalls: 0,
      estimatedTokens: 0,
      latencyMs: 1,
    });
    context.getMutable().executionState.specialists.push({
      specialistId: 'code',
      taskId: 'code-initial',
      status: 'completed',
      modelCalls: 1,
      estimatedTokens: 20,
      latencyMs: 3,
    });

    const impactPlan = strategy.plan({
      operation: 'impact',
      noModel: false,
      context: context.view(),
      availableCapabilities: ['dependency', 'code', 'impact', 'evidence_review'],
      limits: resolveLimits(),
    });
    expect(impactPlan.tasks.some((t) => t.kind === 'analyze_impact')).toBe(true);

    context.getMutable().executionState.budget.estimatedTokensUsed = 999_999;
    const tokenExhausted = strategy.plan({
      operation: 'impact',
      noModel: false,
      context: context.view(),
      availableCapabilities: ['dependency', 'code', 'impact', 'evidence_review'],
      limits: resolveLimits(),
    });
    expect(tokenExhausted.reason).toBe('budget_exhausted');
  });

  it('builds stable idempotency keys with feedback', () => {
    expect(
      taskIdempotencyKey({
        specialistId: 'code',
        taskId: 'revise-f1',
        basedOnVersion: 2,
        feedback: 'fix refs',
      }),
    ).not.toBe(
      taskIdempotencyKey({
        specialistId: 'code',
        taskId: 'revise-f1',
        basedOnVersion: 2,
      }),
    );
  });
});