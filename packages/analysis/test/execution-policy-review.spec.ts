import { describe, expect, it } from 'vitest';

import { resolveLimits } from '../src/contracts/limits.js';
import {
  DeterministicPlanningStrategy,
  taskIdempotencyKey,
} from '../src/reasoning/execution-policy.js';
import { createReasoningContext } from '../src/reasoning/shared-reasoning-context.js';
import { buildSeedFromFixture } from './helpers/reasoning-fixture.js';

describe('DeterministicPlanningStrategy review scheduling', () => {
  it('schedules evidence review after specialist waves complete', () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture('impact');
    const context = createReasoningContext({
      executionId: 'plan-review',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
    const strategy = new DeterministicPlanningStrategy();

    for (const taskId of ['dep-initial', 'code-initial', 'impact-initial']) {
      context.getMutable().executionState.specialists.push({
        specialistId: taskId.startsWith('dep')
          ? 'dependency'
          : taskId.startsWith('code')
            ? 'code'
            : 'impact',
        taskId,
        status: 'completed',
        modelCalls: taskId === 'code-initial' ? 1 : 0,
        estimatedTokens: taskId === 'code-initial' ? 5 : 0,
        latencyMs: 1,
      });
    }

    context.getMutable().reviewedContextVersion = 0;
    context.getMutable().hypotheses.push({
      findingId: 'needs-review',
      finding: {
        kind: 'hypothesis',
        id: 'needs-review',
        field: 'behavior',
        text: 'Hipótesis nueva que requiere revisión tras especialistas.',
        evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
        epistemicStatus: 'hypothesis',
      },
      status: 'Proposed',
      specialistId: 'code',
      contributionId: 'c-new',
      history: [{ status: 'Proposed', atVersion: 2 }],
      reviewRounds: 0,
    });

    const plan = strategy.plan({
      operation: 'impact',
      noModel: false,
      context: context.view(),
      availableCapabilities: [
        'dependency',
        'code',
        'impact',
        'evidence_review',
      ],
      limits: resolveLimits(),
    });

    expect(plan.tasks.some((t) => t.kind === 'review_evidence')).toBe(true);
    expect(plan.reason).toBe('planned');
  });

  it('schedules revise tasks for findings awaiting revision', () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const context = createReasoningContext({
      executionId: 'plan-revise',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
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
        status: 'completed',
        modelCalls: 1,
        estimatedTokens: 10,
        latencyMs: 1,
      },
    );

    context.getMutable().hypotheses.push({
      findingId: 'revise-me',
      finding: {
        kind: 'hypothesis',
        id: 'revise-me',
        field: 'behavior',
        text: 'Hipótesis a corregir con detalle suficiente.',
        evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
        epistemicStatus: 'hypothesis',
      },
      status: 'RevisionRequested',
      specialistId: 'code',
      contributionId: 'c1',
      history: [{ status: 'RevisionRequested', atVersion: 1 }],
      reviewRounds: 1,
      reviewFeedback: 'añade condiciones',
    });

    const plan = new DeterministicPlanningStrategy().plan({
      operation: 'explain',
      noModel: false,
      context: context.view(),
      availableCapabilities: ['dependency', 'code', 'evidence_review'],
      limits: resolveLimits(),
    });

    expect(
      plan.tasks.some(
        (t) => t.kind === 'revise_finding' && t.targetFindingId === 'revise-me',
      ),
    ).toBe(true);
  });

  it('skips revision tasks already recorded in completedTaskKeys', () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const context = createReasoningContext({
      executionId: 'plan-revise-skip',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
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
        status: 'completed',
        modelCalls: 1,
        estimatedTokens: 10,
        latencyMs: 1,
      },
    );
    context.getMutable().hypotheses.push({
      findingId: 'revise-done',
      finding: {
        kind: 'hypothesis',
        id: 'revise-done',
        field: 'behavior',
        text: 'Hipótesis ya corregida con detalle suficiente.',
        evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
        epistemicStatus: 'hypothesis',
      },
      status: 'RevisionRequested',
      specialistId: 'code',
      contributionId: 'c2',
      history: [{ status: 'RevisionRequested', atVersion: 1 }],
      reviewRounds: 1,
      reviewFeedback: 'ok',
    });
    context.getMutable().executionState.completedTaskKeys.push(
      taskIdempotencyKey({
        specialistId: 'code',
        taskId: 'revise-revise-done-r1',
        basedOnVersion: context.contextVersion,
        feedback: 'ok',
        reviewRounds: 1,
      }),
    );

    const plan = new DeterministicPlanningStrategy().plan({
      operation: 'explain',
      noModel: false,
      context: context.view(),
      availableCapabilities: ['dependency', 'code', 'evidence_review'],
      limits: resolveLimits({ maxReviewRounds: 3 }),
    });
    expect(plan.tasks.some((t) => t.targetFindingId === 'revise-done')).toBe(
      false,
    );
  });

  it('prioritizes behavior revise over responsibility and motivation', () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const context = createReasoningContext({
      executionId: 'plan-priority',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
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
        status: 'completed',
        modelCalls: 1,
        estimatedTokens: 10,
        latencyMs: 1,
      },
    );
    const ev = seed.authorizedIds.evidenceIds[0]!;
    for (const [id, field] of [
      ['code-motivation', 'motivation'],
      ['code-responsibility', 'responsibility'],
      ['code-behavior', 'behavior'],
    ] as const) {
      context.getMutable().hypotheses.push({
        findingId: id,
        finding: {
          kind: 'hypothesis',
          id,
          field,
          text: `hipótesis ${field} con detalle suficiente para revisión.`,
          evidenceRefs: [ev],
          epistemicStatus: 'hypothesis',
        },
        status: 'RevisionRequested',
        specialistId: 'code',
        contributionId: `c-${field}`,
        history: [{ status: 'RevisionRequested', atVersion: 2 }],
        reviewRounds: 1,
        reviewFeedback: `fix-${field}`,
      });
    }
    const plan = new DeterministicPlanningStrategy().plan({
      operation: 'explain',
      noModel: false,
      context: context.view(),
      availableCapabilities: ['dependency', 'code', 'evidence_review'],
      limits: resolveLimits(),
    });
    expect(plan.tasks).toHaveLength(1);
    expect(plan.tasks[0]?.targetFindingId).toBe('code-behavior');
  });

  it('never co-schedules review_evidence with revise_finding', () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const context = createReasoningContext({
      executionId: 'plan-mutex',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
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
      estimatedTokens: 10,
      latencyMs: 1,
    });
    context.getMutable().reviewedContextVersion = 0;
    context.getMutable().hypotheses.push(
      {
        findingId: 'needs-review',
        finding: {
          kind: 'hypothesis',
          id: 'needs-review',
          field: 'behavior',
          text: 'Hipótesis propuesta que aún requiere revisión de evidencia.',
          evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
          epistemicStatus: 'hypothesis',
        },
        status: 'Proposed',
        specialistId: 'code',
        contributionId: 'c-prop',
        history: [{ status: 'Proposed', atVersion: 2 }],
        reviewRounds: 0,
      },
      {
        findingId: 'revise-me',
        finding: {
          kind: 'hypothesis',
          id: 'revise-me',
          field: 'responsibility',
          text: 'Hipótesis a corregir con detalle suficiente para no ser trivial.',
          evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
          epistemicStatus: 'hypothesis',
        },
        status: 'RevisionRequested',
        specialistId: 'code',
        contributionId: 'c-rev',
        history: [{ status: 'RevisionRequested', atVersion: 2 }],
        reviewRounds: 1,
        reviewFeedback: 'añade condiciones',
      },
    );

    const plan = new DeterministicPlanningStrategy().plan({
      operation: 'explain',
      noModel: false,
      context: context.view(),
      availableCapabilities: ['dependency', 'code', 'evidence_review'],
      limits: resolveLimits(),
    });

    expect(
      plan.tasks.some((t) => t.kind === 'review_evidence') &&
        plan.tasks.some((t) => t.kind === 'revise_finding'),
    ).toBe(false);
    expect(plan.tasks.filter((t) => t.kind === 'revise_finding')).toHaveLength(
      1,
    );
    expect(plan.tasks.some((t) => t.kind === 'review_evidence')).toBe(false);
  });

  it('schedules only evidence review when no executable revises remain', () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const context = createReasoningContext({
      executionId: 'plan-review-only',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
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
      estimatedTokens: 10,
      latencyMs: 1,
    });
    context.getMutable().reviewedContextVersion = 0;
    context.getMutable().hypotheses.push({
      findingId: 'revised-pending',
      finding: {
        kind: 'hypothesis',
        id: 'revised-pending',
        field: 'behavior',
        text: 'Hipótesis revisada pendiente de nueva pasada del revisor.',
        evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
        epistemicStatus: 'hypothesis',
      },
      status: 'Revised',
      specialistId: 'code',
      contributionId: 'c-revised',
      history: [{ status: 'Revised', atVersion: 3 }],
      reviewRounds: 1,
    });

    const plan = new DeterministicPlanningStrategy().plan({
      operation: 'explain',
      noModel: false,
      context: context.view(),
      availableCapabilities: ['dependency', 'code', 'evidence_review'],
      limits: resolveLimits(),
    });

    expect(plan.tasks.some((t) => t.kind === 'review_evidence')).toBe(true);
    expect(plan.tasks.some((t) => t.kind === 'revise_finding')).toBe(false);
  });

  it('returns no_runnable_tasks when nothing remains to do', () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const context = createReasoningContext({
      executionId: 'plan-idle',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
    context.getMutable().executionState.specialists.push({
      specialistId: 'dependency',
      taskId: 'dep-initial',
      status: 'completed',
      modelCalls: 0,
      estimatedTokens: 0,
      latencyMs: 1,
    });
    context.getMutable().reviewedContextVersion = 99;

    const plan = new DeterministicPlanningStrategy().plan({
      operation: 'explain',
      noModel: true,
      context: context.view(),
      availableCapabilities: ['dependency', 'code', 'evidence_review'],
      limits: resolveLimits(),
    });
    expect(plan.reason).toBe('no_runnable_tasks');
  });

  it('skips already completed task ids when replanning', () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const context = createReasoningContext({
      executionId: 'plan-filter',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
    context.getMutable().executionState.specialists.push({
      specialistId: 'dependency',
      taskId: 'dep-initial',
      status: 'completed',
      modelCalls: 0,
      estimatedTokens: 0,
      latencyMs: 1,
    });

    const strategy = new DeterministicPlanningStrategy();
    const first = strategy.plan({
      operation: 'explain',
      noModel: true,
      context: context.view(),
      availableCapabilities: ['dependency', 'evidence_review'],
      limits: resolveLimits(),
    });
    expect(first.tasks.some((t) => t.taskId === 'dep-initial')).toBe(false);
    expect(first.reason).not.toBe('planned');
  });
});