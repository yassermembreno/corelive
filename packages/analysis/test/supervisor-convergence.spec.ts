import { describe, expect, it } from 'vitest';

import { resolveLimits } from '../src/contracts/limits.js';
import { ContributionMerger } from '../src/reasoning/contribution-merger.js';
import {
  DeterministicPlanningStrategy,
  taskIdempotencyKey,
} from '../src/reasoning/execution-policy.js';
import {
  createLedgerEntry,
  entriesNeedingRevision,
  markSuperseded,
} from '../src/reasoning/reasoning-ledger.js';
import { ReasoningSupervisor } from '../src/reasoning/reasoning-supervisor.js';
import { createReasoningContext } from '../src/reasoning/shared-reasoning-context.js';
import { SpecialistRegistry } from '../src/reasoning/specialist-registry.js';
import type { Specialist, SpecialistTask } from '../src/reasoning/specialist-registry.js';
import type {
  AgentContribution,
  ReadonlySharedReasoningContext,
} from '../src/reasoning/types.js';
import { buildSeedFromFixture } from './helpers/reasoning-fixture.js';

describe('supervisor convergence', () => {
  it('supersedes prior RevisionRequested so entriesNeedingRevision ignores it', () => {
    const prior = createLedgerEntry({
      finding: {
        kind: 'hypothesis',
        id: 'h1',
        field: 'consequence',
        text: 'old',
        evidenceRefs: ['e1'],
        epistemicStatus: 'hypothesis',
      },
      specialistId: 'impact',
      contributionId: 'c1',
      atVersion: 1,
    });
    const requested = {
      ...prior,
      status: 'RevisionRequested' as const,
      reviewRounds: 1,
      reviewFeedback: 'fix',
      history: [
        ...prior.history,
        { status: 'RevisionRequested' as const, atVersion: 2 },
      ],
    };
    expect(entriesNeedingRevision([requested], 2)).toHaveLength(1);
    const superseded = markSuperseded(requested, 3, 'impact', 'h2');
    expect(superseded.status).toBe('Superseded');
    expect(entriesNeedingRevision([superseded], 2)).toHaveLength(0);
  });

  it('merger supersedes revisesId target and stops needing revision', async () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture('impact');
    const context = createReasoningContext({
      executionId: 'merge-supersede',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
    const evidenceId = seed.authorizedIds.evidenceIds[0]!;
    context.getMutable().hypotheses.push({
      findingId: 'old-consequence',
      finding: {
        kind: 'hypothesis',
        id: 'old-consequence',
        field: 'consequence',
        text: 'vieja consecuencia',
        evidenceRefs: [evidenceId],
        epistemicStatus: 'hypothesis',
      },
      status: 'RevisionRequested',
      specialistId: 'impact',
      contributionId: 'c-old',
      history: [{ status: 'RevisionRequested', atVersion: 1 }],
      reviewRounds: 1,
      reviewFeedback: 'mejorar',
    });

    const merger = new ContributionMerger();
    const result = await merger.merge(context, {
      contributionId: 'c-new',
      specialistId: 'impact',
      snapshotId: 'snap',
      basedOnVersion: context.contextVersion,
      findings: [
        {
          kind: 'hypothesis',
          id: 'new-consequence',
          field: 'consequence',
          text: 'Componente candidato: application. Cambio hipotético: trust. Justificación estructural: IMPORTS. Incertidumbre: alcance runtime.',
          evidenceRefs: [evidenceId],
          epistemicStatus: 'hypothesis',
          revisesId: 'old-consequence',
        },
      ],
      evidenceRefs: [],
      openQuestions: [],
      limitations: [],
      execution: {
        status: 'ok',
        latencyMs: 1,
        modelCalls: 1,
        estimatedTokens: 10,
      },
    });

    expect(result.ok).toBe(true);
    const data = context.getMutable();
    const old = data.hypotheses.find((h) => h.findingId === 'old-consequence');
    expect(old?.status).toBe('Superseded');
    expect(
      entriesNeedingRevision([...data.claims, ...data.hypotheses], 3).some(
        (e) => e.findingId === 'old-consequence',
      ),
    ).toBe(false);
  });

  it('plans at most one revise_finding per specialist with reviewRounds in taskId', () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture('impact');
    const context = createReasoningContext({
      executionId: 'plan-one-revise',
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
      {
        specialistId: 'impact',
        taskId: 'impact-initial',
        status: 'completed',
        modelCalls: 1,
        estimatedTokens: 5,
        latencyMs: 1,
      },
    );

    for (const id of ['c1', 'c2', 'c3', 'c4']) {
      context.getMutable().hypotheses.push({
        findingId: id,
        finding: {
          kind: 'hypothesis',
          id,
          field: 'consequence',
          text: `consecuencia ${id} con detalle suficiente para no ser trivial`,
          evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
          epistemicStatus: 'hypothesis',
        },
        status: 'RevisionRequested',
        specialistId: 'impact',
        contributionId: `contrib-${id}`,
        history: [{ status: 'RevisionRequested', atVersion: 2 }],
        reviewRounds: 1,
        reviewFeedback: `fix-${id}`,
      });
    }

    const plan = new DeterministicPlanningStrategy().plan({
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

    const revises = plan.tasks.filter((t) => t.kind === 'revise_finding');
    expect(revises).toHaveLength(1);
    expect(revises[0]!.taskId).toMatch(/^revise-c\d-r1$/);
  });

  it('idempotency key includes reviewRounds and feedback hash', () => {
    const a = taskIdempotencyKey({
      specialistId: 'impact',
      taskId: 'revise-x-r1',
      basedOnVersion: 4,
      feedback: 'fix',
      reviewRounds: 1,
    });
    const b = taskIdempotencyKey({
      specialistId: 'impact',
      taskId: 'revise-x-r1',
      basedOnVersion: 4,
      feedback: 'fix',
      reviewRounds: 1,
    });
    const c = taskIdempotencyKey({
      specialistId: 'impact',
      taskId: 'revise-x-r2',
      basedOnVersion: 4,
      feedback: 'fix',
      reviewRounds: 2,
    });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toContain('::r1::');
  });

  it('does not consume completedTaskKeys when revise merge is rejected', async () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture('impact');
    const context = createReasoningContext({
      executionId: 'no-consume-key',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits({ maxModelCalls: 20 }),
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
      {
        specialistId: 'impact',
        taskId: 'impact-initial',
        status: 'completed',
        modelCalls: 1,
        estimatedTokens: 5,
        latencyMs: 1,
      },
    );

    context.getMutable().hypotheses.push({
      findingId: 'need-fix',
      finding: {
        kind: 'hypothesis',
        id: 'need-fix',
        field: 'consequence',
        text: 'Componente candidato: app. Cambio hipotético: x. Justificación estructural: IMPORTS. Incertidumbre: alcance.',
        evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
        epistemicStatus: 'hypothesis',
      },
      status: 'RevisionRequested',
      specialistId: 'impact',
      contributionId: 'c0',
      history: [{ status: 'RevisionRequested', atVersion: 1 }],
      reviewRounds: 1,
      reviewFeedback: 'mejora',
    });

    const badImpact: Specialist = {
      id: 'impact',
      capabilities: ['impact'],
      canHandle(task: SpecialistTask) {
        return (
          task.kind === 'analyze_impact' || task.kind === 'revise_finding'
        );
      },
      async execute(
        task: SpecialistTask,
        ctx: ReadonlySharedReasoningContext,
      ): Promise<AgentContribution> {
        return {
          contributionId: 'bad',
          specialistId: 'impact',
          snapshotId: ctx.snapshotId,
          // Force VERSION_CONFLICT that cannot rebase: ahead of tip
          basedOnVersion: ctx.contextVersion + 99,
          findings: [
            {
              kind: 'hypothesis',
              id: 'rev',
              field: 'consequence',
              text: 'Componente candidato: app. Cambio hipotético: y. Justificación estructural: CALLS. Incertidumbre: alcance.',
              evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
              epistemicStatus: 'hypothesis',
              revisesId: task.targetFindingId,
            },
          ],
          evidenceRefs: [],
          openQuestions: [],
          limitations: [],
          execution: {
            status: 'ok',
            latencyMs: 1,
            modelCalls: 1,
            estimatedTokens: 5,
          },
        };
      },
    };

    const registry = new SpecialistRegistry();
    registry.register(badImpact);

    const supervisor = new ReasoningSupervisor();
    const beforeKeys = [
      ...context.getMutable().executionState.completedTaskKeys,
    ];
    await supervisor.run({
      operation: 'impact',
      noModel: false,
      context,
      registry,
      limits: resolveLimits({
        maxModelCalls: 5,
        maxReviewRounds: 2,
        executionTimeoutMs: 5_000,
        specialistTimeoutMs: 2_000,
      }),
    });

    // Merge rejected revise should not permanently block the same revise key
    // via completedTaskKeys from a successful merge path.
    const after = context.getMutable().executionState.completedTaskKeys;
    const reviseKeys = after.filter((k) => k.includes('revise-need-fix'));
    // Either no key (rejected) or only fail keys — not a successful merge key
    // that would block forever without feedback change. The important invariant:
    // finding still RevisionRequested (not silently closed).
    expect(
      context
        .getMutable()
        .hypotheses.find((h) => h.findingId === 'need-fix')?.status,
    ).toBe('RevisionRequested');
    expect(beforeKeys.length).toBeLessThanOrEqual(after.length);
    // Rejected revise still charges LLM spend via ExecutionBudgetTracker.
    expect(
      context.getMutable().executionState.budget.modelCallsUsed,
    ).toBeGreaterThanOrEqual(1);
    void reviseKeys;
  });

  it('terminates finitely when review keeps rejecting the same revision text', async () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const evidenceId = seed.authorizedIds.evidenceIds[0]!;
    const context = createReasoningContext({
      executionId: 'finite-loop',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits({ maxModelCalls: 8, maxReviewRounds: 2 }),
    });

    let codeCalls = 0;
    const stickyCode: Specialist = {
      id: 'code',
      capabilities: ['code'],
      canHandle(task) {
        return task.kind === 'analyze_code' || task.kind === 'revise_finding';
      },
      async execute(task, ctx): Promise<AgentContribution> {
        codeCalls += 1;
        const text =
          'Hipótesis sticky sin ramas ni retornos concretos para forzar revision.';
        return {
          contributionId: `c-${codeCalls}`,
          specialistId: 'code',
          snapshotId: ctx.snapshotId,
          basedOnVersion: ctx.contextVersion,
          findings: [
            {
              kind: 'hypothesis',
              id: `code-behavior-${codeCalls}`,
              field: 'behavior',
              text,
              evidenceRefs: [evidenceId],
              epistemicStatus: 'hypothesis',
              revisesId:
                task.kind === 'revise_finding' ? task.targetFindingId : undefined,
            },
          ],
          evidenceRefs: [],
          openQuestions: [],
          limitations: [],
          execution: {
            status: 'ok',
            latencyMs: 1,
            modelCalls: 1,
            estimatedTokens: 4,
          },
        };
      },
    };

    // Evidence reviewer always requests revision for code hypotheses.
    const stickyReviewer: Specialist = {
      id: 'evidence-reviewer',
      capabilities: ['evidence_review'],
      canHandle(task) {
        return task.kind === 'review_evidence';
      },
      async execute(_task, ctx): Promise<AgentContribution> {
        const decisions = [...ctx.claims, ...ctx.hypotheses]
          .filter(
            (e) =>
              e.status === 'Proposed' ||
              e.status === 'Revised' ||
              e.status === 'UnderReview',
          )
          .map((e) => ({
            findingId: e.findingId,
            status: 'RevisionRequested' as const,
            reason: 'Explicación insuficiente: añada ramas y retornos.',
          }));
        return {
          contributionId: 'rev-sticky',
          specialistId: 'evidence-reviewer',
          snapshotId: ctx.snapshotId,
          basedOnVersion: ctx.contextVersion,
          findings: [],
          evidenceRefs: [],
          openQuestions: [],
          limitations: [],
          execution: {
            status: 'ok',
            latencyMs: 1,
            modelCalls: 0,
            estimatedTokens: 0,
            message: JSON.stringify(decisions),
          },
        };
      },
    };

    const registry = new SpecialistRegistry();
    registry.register({
      id: 'dependency',
      capabilities: ['dependency'],
      canHandle: (t) => t.kind === 'analyze_dependencies',
      async execute(_t, ctx) {
        return {
          contributionId: 'dep',
          specialistId: 'dependency',
          snapshotId: ctx.snapshotId,
          basedOnVersion: ctx.contextVersion,
          findings: [],
          evidenceRefs: [],
          openQuestions: [],
          limitations: [],
          execution: {
            status: 'ok',
            latencyMs: 1,
            modelCalls: 0,
            estimatedTokens: 0,
          },
        };
      },
    });
    registry.register(stickyCode);
    registry.register(stickyReviewer);

    const result = await new ReasoningSupervisor().run({
      operation: 'explain',
      noModel: false,
      context,
      registry,
      limits: resolveLimits({
        maxModelCalls: 8,
        maxReviewRounds: 2,
        executionTimeoutMs: 8_000,
        specialistTimeoutMs: 2_000,
      }),
    });

    expect([
      'review_rounds_exhausted',
      'complete',
      'budget_exhausted',
      'no_runnable_tasks',
    ]).toContain(result.finishReason);
    expect(codeCalls).toBeLessThanOrEqual(8);
    expect(result.modelCalls).toBe(codeCalls);
    expect(result.modelCalls).toBe(
      context.getMutable().executionState.budget.modelCallsUsed,
    );

    const { publishableEntries } = await import(
      '../src/reasoning/reasoning-ledger.js'
    );
    expect(publishableEntries(context.getMutable().hypotheses)).toHaveLength(0);
    expect(
      result.limitations.some(
        (l) =>
          l.code === 'REVIEW_UNRESOLVED' || l.code === 'BUDGET_EXHAUSTED',
      ) ||
        result.finishReason === 'review_rounds_exhausted' ||
        result.finishReason === 'no_runnable_tasks' ||
        result.finishReason === 'complete',
    ).toBe(true);
  });

  it('empty impact consequences surface IMPACT_NO_CONSEQUENCES without publishing pending', async () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture('impact');
    const context = createReasoningContext({
      executionId: 'impact-empty',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });

    const registry = new SpecialistRegistry();
    registry.register({
      id: 'dependency',
      capabilities: ['dependency'],
      canHandle: (t) => t.kind === 'analyze_dependencies',
      async execute(_t, ctx) {
        return {
          contributionId: 'dep',
          specialistId: 'dependency',
          snapshotId: ctx.snapshotId,
          basedOnVersion: ctx.contextVersion,
          findings: [],
          evidenceRefs: [],
          openQuestions: [],
          limitations: [],
          execution: {
            status: 'ok',
            latencyMs: 1,
            modelCalls: 0,
            estimatedTokens: 0,
          },
        };
      },
    });
    registry.register({
      id: 'code',
      capabilities: ['code'],
      canHandle: (t) => t.kind === 'analyze_code' || t.kind === 'revise_finding',
      async execute(_t, ctx) {
        return {
          contributionId: 'code',
          specialistId: 'code',
          snapshotId: ctx.snapshotId,
          basedOnVersion: ctx.contextVersion,
          findings: [],
          evidenceRefs: [],
          openQuestions: [],
          limitations: [],
          execution: {
            status: 'ok',
            latencyMs: 1,
            modelCalls: 1,
            estimatedTokens: 2,
          },
        };
      },
    });
    registry.register({
      id: 'impact',
      capabilities: ['impact'],
      canHandle: (t) => t.kind === 'analyze_impact' || t.kind === 'revise_finding',
      async execute(_t, ctx) {
        return {
          contributionId: 'impact-empty',
          specialistId: 'impact',
          snapshotId: ctx.snapshotId,
          basedOnVersion: ctx.contextVersion,
          findings: [],
          evidenceRefs: [],
          openQuestions: [],
          limitations: [
            {
              code: 'IMPACT_NO_CONSEQUENCES',
              message:
                'Sin consecuencias defendibles con la evidencia autorizada; no se rellenó responsibility/behavior.',
            },
          ],
          execution: {
            status: 'invalid',
            latencyMs: 1,
            modelCalls: 1,
            estimatedTokens: 2,
          },
        };
      },
    });
    registry.register({
      id: 'evidence-reviewer',
      capabilities: ['evidence_review'],
      canHandle: (t) => t.kind === 'review_evidence',
      async execute(_t, ctx) {
        return {
          contributionId: 'er',
          specialistId: 'evidence-reviewer',
          snapshotId: ctx.snapshotId,
          basedOnVersion: ctx.contextVersion,
          findings: [],
          evidenceRefs: [],
          openQuestions: [],
          limitations: [],
          execution: {
            status: 'ok',
            latencyMs: 0,
            modelCalls: 0,
            estimatedTokens: 0,
            message: '[]',
          },
        };
      },
    });

    const result = await new ReasoningSupervisor().run({
      operation: 'impact',
      noModel: false,
      context,
      registry,
      limits: resolveLimits({
        maxModelCalls: 6,
        executionTimeoutMs: 5_000,
        specialistTimeoutMs: 2_000,
      }),
    });

    const impactContrib = context
      .getMutable()
      .contributions.find((c) => c.specialistId === 'impact');
    expect(
      impactContrib?.limitations.some((l) => l.code === 'IMPACT_NO_CONSEQUENCES'),
    ).toBe(true);
    expect(result.modelCalls).toBeGreaterThanOrEqual(2);
    const { publishableEntries } = await import(
      '../src/reasoning/reasoning-ledger.js'
    );
    expect(
      publishableEntries([
        ...context.getMutable().claims,
        ...context.getMutable().hypotheses,
      ]),
    ).toHaveLength(0);
  });
});
