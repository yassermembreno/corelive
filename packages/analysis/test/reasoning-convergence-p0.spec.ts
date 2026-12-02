import { describe, expect, it } from 'vitest';

import { EdgeType } from '@corelive/domain';

import { resolveLimits } from '../src/contracts/limits.js';
import { silentAnalysisLogger } from '../src/logging.js';
import { ContributionMerger } from '../src/reasoning/contribution-merger.js';
import { DeterministicPlanningStrategy } from '../src/reasoning/execution-policy.js';
import { adaptContextToInferred } from '../src/reasoning/report-adapter.js';
import {
  isParticipationNullFeedback,
  publishableEntries,
  rejectLedgerEntry,
  reviseFieldPriority,
} from '../src/reasoning/reasoning-ledger.js';
import { ReasoningSupervisor } from '../src/reasoning/reasoning-supervisor.js';
import { createReasoningContext } from '../src/reasoning/shared-reasoning-context.js';
import { SpecialistRegistry } from '../src/reasoning/specialist-registry.js';
import type { Specialist, SpecialistTask } from '../src/reasoning/specialist-registry.js';
import { EvidenceReviewer } from '../src/reasoning/specialists/evidence-reviewer.js';
import type {
  AgentContribution,
  ReadonlySharedReasoningContext,
} from '../src/reasoning/types.js';
import type { SemanticFacts } from '../src/tools/semantic-facts-extractor.js';
import { buildSeedFromFixture } from './helpers/reasoning-fixture.js';

function registerReviewer(registry: SpecialistRegistry): void {
  registry.register(new EvidenceReviewer());
}

describe('reasoning convergence P0', () => {
  it('ledger helpers cover participation-null and field priority', () => {
    expect(reviseFieldPriority('behavior')).toBeLessThan(
      reviseFieldPriority('responsibility'),
    );
    expect(reviseFieldPriority('responsibility')).toBeLessThan(
      reviseFieldPriority('participation'),
    );
    expect(reviseFieldPriority(undefined)).toBeGreaterThan(
      reviseFieldPriority('motivation'),
    );
    expect(isParticipationNullFeedback(undefined)).toBe(false);
    expect(isParticipationNullFeedback('ok')).toBe(false);
    expect(
      isParticipationNullFeedback('use null si no hay evidencia'),
    ).toBe(true);

    const closed = rejectLedgerEntry(
      {
        findingId: 'x',
        finding: {
          kind: 'hypothesis',
          id: 'x',
          field: 'participation',
          text: 'weak',
          evidenceRefs: ['e'],
          epistemicStatus: 'hypothesis',
        },
        status: 'RevisionRequested',
        specialistId: 'code',
        contributionId: 'c',
        history: [{ status: 'RevisionRequested', atVersion: 1 }],
        reviewRounds: 1,
        reviewFeedback: 'use null',
      },
      { reason: 'cleared', reviewerId: 'test', atVersion: 2 },
    );
    expect(closed.status).toBe('Rejected');
    expect(
      rejectLedgerEntry(closed, {
        reason: 'again',
        reviewerId: 'test',
        atVersion: 3,
      }).status,
    ).toBe('Rejected');
    expect(
      rejectLedgerEntry(
        { ...closed, status: 'Accepted' },
        { reason: 'noop', reviewerId: 'test', atVersion: 4 },
      ).status,
    ).toBe('Accepted');
    expect(
      rejectLedgerEntry(
        { ...closed, status: 'Superseded' },
        { reason: 'noop', reviewerId: 'test', atVersion: 4 },
      ).status,
    ).toBe('Superseded');
    expect(reviseFieldPriority('consequence')).toBeLessThan(
      reviseFieldPriority('motivation'),
    );
    expect(reviseFieldPriority('other')).toBe(5);
    expect(
      isParticipationNullFeedback(
        'participation debe aportar una relación; use null si no hay evidencia.',
      ),
    ).toBe(true);
    expect(
      isParticipationNullFeedback(
        'participation no aporta interacción; null si no existe evidencia',
      ),
    ).toBe(true);
    expect(
      isParticipationNullFeedback(
        'participation no aporta interacción o relación respaldada',
      ),
    ).toBe(true);
  });

  it('merger rejects unchanged revision text', async () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const evidenceId = seed.authorizedIds.evidenceIds[0]!;
    const context = createReasoningContext({
      executionId: 'merge-unchanged',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
    const text = 'mismo texto de hipótesis con suficiente longitud.';
    context.getMutable().hypotheses.push({
      findingId: 'code-behavior',
      finding: {
        kind: 'hypothesis',
        id: 'code-behavior',
        field: 'behavior',
        text,
        evidenceRefs: [evidenceId],
        epistemicStatus: 'hypothesis',
      },
      status: 'RevisionRequested',
      specialistId: 'code',
      contributionId: 'c0',
      history: [{ status: 'RevisionRequested', atVersion: 1 }],
      reviewRounds: 1,
      reviewFeedback: 'fix',
    });
    const merged = await new ContributionMerger().merge(context, {
      contributionId: 'c1',
      specialistId: 'code',
      snapshotId: 'snap',
      basedOnVersion: context.contextVersion,
      findings: [
        {
          kind: 'hypothesis',
          id: 'code-behavior',
          field: 'behavior',
          text,
          evidenceRefs: [evidenceId],
          epistemicStatus: 'hypothesis',
          revisesId: 'code-behavior',
        },
      ],
      evidenceRefs: [],
      openQuestions: [],
      limitations: [],
      execution: {
        status: 'ok',
        latencyMs: 1,
        modelCalls: 1,
        estimatedTokens: 2,
      },
    });
    expect(merged.ok).toBe(false);
    if (!merged.ok) expect(merged.code).toBe('UNCHANGED_REVISION');
  });

  it('1. budget exhausted with pending Proposed runs final deterministic review', async () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const evidenceId = seed.authorizedIds.evidenceIds[0]!;
    const context = createReasoningContext({
      executionId: 'final-review-budget',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits({ maxModelCalls: 0 }),
    });
    // Mark proposing waves done so review can run.
    context.getMutable().executionState.specialists.push(
      {
        specialistId: 'dependency',
        taskId: 'dep-initial',
        status: 'completed',
        modelCalls: 0,
        estimatedTokens: 0,
        latencyMs: 0,
      },
      {
        specialistId: 'code',
        taskId: 'code-initial',
        status: 'completed',
        modelCalls: 0,
        estimatedTokens: 0,
        latencyMs: 0,
      },
    );
    context.getMutable().hypotheses.push({
      findingId: 'code-behavior',
      finding: {
        kind: 'hypothesis',
        id: 'code-behavior',
        field: 'behavior',
        text:
          "Si typeof val === 'function' retorna val; si val === true crea una función; delega en proxyaddr.compile con incertidumbre.",
        evidenceRefs: [evidenceId],
        epistemicStatus: 'hypothesis',
      },
      status: 'Proposed',
      specialistId: 'code',
      contributionId: 'c1',
      history: [{ status: 'Proposed', atVersion: 1 }],
      reviewRounds: 0,
    });
    context.getMutable().reviewedContextVersion = 0;

    const registry = new SpecialistRegistry();
    registerReviewer(registry);

    const prevDebug = process.env.CORELIVE_ANALYSIS_DEBUG;
    process.env.CORELIVE_ANALYSIS_DEBUG = '1';
    try {
      const result = await new ReasoningSupervisor().run({
        operation: 'explain',
        noModel: false,
        context,
        registry,
        limits: resolveLimits({
          maxModelCalls: 0,
          maxReviewRounds: 2,
          executionTimeoutMs: 5_000,
          specialistTimeoutMs: 2_000,
        }),
        logger: silentAnalysisLogger,
      });

      expect(result.finishReason).toBe('budget_exhausted');
      expect(result.limitations.some((l) => l.code === 'BUDGET_EXHAUSTED')).toBe(
        true,
      );
      const pending = [
        ...context.getMutable().claims,
        ...context.getMutable().hypotheses,
      ].filter(
        (e) =>
          e.status === 'Proposed' ||
          e.status === 'Revised' ||
          e.status === 'UnderReview',
      );
      expect(pending).toHaveLength(0);
      expect(
        context
          .getMutable()
          .executionState.specialists.some((s) =>
            s.taskId.startsWith('review-final-budget'),
          ),
      ).toBe(true);
    } finally {
      if (prevDebug === undefined) delete process.env.CORELIVE_ANALYSIS_DEBUG;
      else process.env.CORELIVE_ANALYSIS_DEBUG = prevDebug;
    }
  });

  it('1b. budget exhausted with no unreviewed findings skips final review', async () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const context = createReasoningContext({
      executionId: 'budget-clean',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits({ maxModelCalls: 0 }),
    });
    context.getMutable().executionState.specialists.push(
      {
        specialistId: 'dependency',
        taskId: 'dep-initial',
        status: 'completed',
        modelCalls: 0,
        estimatedTokens: 0,
        latencyMs: 0,
      },
      {
        specialistId: 'code',
        taskId: 'code-initial',
        status: 'completed',
        modelCalls: 0,
        estimatedTokens: 0,
        latencyMs: 0,
      },
    );

    const registry = new SpecialistRegistry();
    registerReviewer(registry);
    const result = await new ReasoningSupervisor().run({
      operation: 'explain',
      noModel: false,
      context,
      registry,
      limits: resolveLimits({
        maxModelCalls: 0,
        executionTimeoutMs: 3_000,
        specialistTimeoutMs: 1_000,
      }),
    });
    expect(result.finishReason).toBe('budget_exhausted');
    expect(
      context
        .getMutable()
        .executionState.specialists.some((s) =>
          s.taskId.startsWith('review-final-budget'),
        ),
    ).toBe(false);
  });

  it('1c. pending_review without evidence reviewer stays pending_review', async () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const evidenceId = seed.authorizedIds.evidenceIds[0]!;
    const context = createReasoningContext({
      executionId: 'pending-no-reviewer',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits({ maxModelCalls: 3 }),
    });
    context.getMutable().executionState.specialists.push(
      {
        specialistId: 'dependency',
        taskId: 'dep-initial',
        status: 'completed',
        modelCalls: 0,
        estimatedTokens: 0,
        latencyMs: 0,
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
        specialistId: 'evidence-reviewer',
        taskId: `review-v${context.contextVersion}`,
        status: 'failed',
        modelCalls: 0,
        estimatedTokens: 0,
        latencyMs: 0,
        error: 'forced',
      },
    );
    context.getMutable().hypotheses.push({
      findingId: 'code-behavior',
      finding: {
        kind: 'hypothesis',
        id: 'code-behavior',
        field: 'behavior',
        text: 'hipótesis propuesta pendiente de revisión con texto largo.',
        evidenceRefs: [evidenceId],
        epistemicStatus: 'hypothesis',
      },
      status: 'Proposed',
      specialistId: 'code',
      contributionId: 'c1',
      history: [{ status: 'Proposed', atVersion: 1 }],
      reviewRounds: 0,
    });
    context.getMutable().reviewedContextVersion = 0;

    // Empty registry → final review cannot run specialist.
    const registry = new SpecialistRegistry();
    const result = await new ReasoningSupervisor().run({
      operation: 'explain',
      noModel: false,
      context,
      registry,
      limits: resolveLimits({
        maxModelCalls: 3,
        executionTimeoutMs: 3_000,
        specialistTimeoutMs: 1_000,
      }),
      strategy: {
        plan: () => ({
          tasks: [],
          done: true,
          reason: 'pending_review',
        }),
      },
    });
    expect(result.finishReason).toBe('pending_review');
    expect(result.limitations.some((l) => l.code === 'PENDING_REVIEW')).toBe(
      true,
    );
  });

  it('2. invalid revise with merge ok does not count as useful revisionAttempt', async () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const evidenceId = seed.authorizedIds.evidenceIds[0]!;
    const context = createReasoningContext({
      executionId: 'invalid-revise',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits({ maxModelCalls: 5 }),
    });
    context.getMutable().executionState.specialists.push(
      {
        specialistId: 'dependency',
        taskId: 'dep-initial',
        status: 'completed',
        modelCalls: 0,
        estimatedTokens: 0,
        latencyMs: 0,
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
      findingId: 'code-behavior',
      finding: {
        kind: 'hypothesis',
        id: 'code-behavior',
        field: 'behavior',
        text: 'texto previo suficiente para no ser trivial en la revisión.',
        evidenceRefs: [evidenceId],
        epistemicStatus: 'hypothesis',
      },
      status: 'RevisionRequested',
      specialistId: 'code',
      contributionId: 'c0',
      history: [{ status: 'RevisionRequested', atVersion: 1 }],
      reviewRounds: 1,
      reviewFeedback: 'mejora',
    });

    const emptyRevise: Specialist = {
      id: 'code',
      capabilities: ['code'],
      canHandle(task: SpecialistTask) {
        return task.kind === 'revise_finding' || task.kind === 'analyze_code';
      },
      async execute(
        _task: SpecialistTask,
        ctx: ReadonlySharedReasoningContext,
      ): Promise<AgentContribution> {
        return {
          contributionId: 'empty-rev',
          specialistId: 'code',
          snapshotId: ctx.snapshotId,
          basedOnVersion: ctx.contextVersion,
          findings: [],
          evidenceRefs: [],
          openQuestions: [],
          limitations: [
            {
              code: 'CODE_SPECIALIST_EMPTY',
              message: 'No valid functional hypotheses extracted',
            },
          ],
          execution: {
            status: 'invalid',
            latencyMs: 1,
            modelCalls: 1,
            estimatedTokens: 3,
          },
        };
      },
    };

    const registry = new SpecialistRegistry();
    registry.register(emptyRevise);
    registerReviewer(registry);

    const result = await new ReasoningSupervisor().run({
      operation: 'explain',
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

    expect(result.metrics.revisionAttempts).toBe(0);
    expect(
      context
        .getMutable()
        .hypotheses.find((h) => h.findingId === 'code-behavior')?.status,
    ).toBe('Rejected');
  });

  it('3b. supervisor closes participation-null without revise and prioritizes behavior', async () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const evidenceId = seed.authorizedIds.evidenceIds[0]!;
    const context = createReasoningContext({
      executionId: 'part-null-close',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits({ maxModelCalls: 4 }),
    });
    context.getMutable().executionState.specialists.push(
      {
        specialistId: 'dependency',
        taskId: 'dep-initial',
        status: 'completed',
        modelCalls: 0,
        estimatedTokens: 0,
        latencyMs: 0,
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
    context.getMutable().hypotheses.push(
      {
        findingId: 'code-participation',
        finding: {
          kind: 'hypothesis',
          id: 'code-participation',
          field: 'participation',
          text: 'La función recibe el parámetro val como entrada.',
          evidenceRefs: [evidenceId],
          epistemicStatus: 'hypothesis',
        },
        status: 'RevisionRequested',
        specialistId: 'code',
        contributionId: 'c-p',
        history: [{ status: 'RevisionRequested', atVersion: 1 }],
        reviewRounds: 1,
        reviewFeedback:
          'participation no aporta interacción; use null si no hay evidencia.',
      },
      {
        findingId: 'code-behavior',
        finding: {
          kind: 'hypothesis',
          id: 'code-behavior',
          field: 'behavior',
          text: 'texto behavior a revisar con detalle suficiente.',
          evidenceRefs: [evidenceId],
          epistemicStatus: 'hypothesis',
        },
        status: 'RevisionRequested',
        specialistId: 'code',
        contributionId: 'c-b',
        history: [{ status: 'RevisionRequested', atVersion: 1 }],
        reviewRounds: 1,
        reviewFeedback: 'añade ramas',
      },
      {
        findingId: 'code-responsibility',
        finding: {
          kind: 'hypothesis',
          id: 'code-responsibility',
          field: 'responsibility',
          text: 'texto responsibility a revisar con detalle suficiente.',
          evidenceRefs: [evidenceId],
          epistemicStatus: 'hypothesis',
        },
        status: 'RevisionRequested',
        specialistId: 'code',
        contributionId: 'c-r',
        history: [{ status: 'RevisionRequested', atVersion: 1 }],
        reviewRounds: 1,
        reviewFeedback: 'añade propósito',
      },
    );

    const plan = new DeterministicPlanningStrategy().plan({
      operation: 'explain',
      noModel: false,
      context: context.view(),
      availableCapabilities: ['dependency', 'code', 'evidence_review'],
      limits: resolveLimits(),
    });
    expect(plan.tasks).toHaveLength(1);
    expect(plan.tasks[0]?.kind).toBe('revise_finding');
    expect(plan.tasks[0]?.targetFindingId).toBe('code-behavior');

    const registry = new SpecialistRegistry();
    registerReviewer(registry);
    registry.register({
      id: 'code',
      capabilities: ['code'],
      canHandle(task: SpecialistTask) {
        return task.kind === 'revise_finding';
      },
      async execute(
        task: SpecialistTask,
        ctx: ReadonlySharedReasoningContext,
      ): Promise<AgentContribution> {
        return {
          contributionId: 'rev',
          specialistId: 'code',
          snapshotId: ctx.snapshotId,
          basedOnVersion: ctx.contextVersion,
          findings: [
            {
              kind: 'hypothesis',
              id: task.targetFindingId ?? 'x',
              field: 'behavior',
              text:
                "Si typeof val === 'function' retorna val; delega en proxyaddr.compile con incertidumbre.",
              evidenceRefs: [evidenceId],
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
            estimatedTokens: 4,
          },
        };
      },
    });

    await new ReasoningSupervisor().run({
      operation: 'explain',
      noModel: false,
      context,
      registry,
      limits: resolveLimits({
        maxModelCalls: 4,
        maxReviewRounds: 2,
        executionTimeoutMs: 5_000,
        specialistTimeoutMs: 2_000,
      }),
    });

    expect(
      context
        .getMutable()
        .hypotheses.find((h) => h.findingId === 'code-participation')?.status,
    ).toBe('Rejected');
  });

  it('3. participation null feedback schedules no revise_finding', () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const evidenceId = seed.authorizedIds.evidenceIds[0]!;
    const context = createReasoningContext({
      executionId: 'part-null',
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
        latencyMs: 0,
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
    const feedback =
      'participation no aporta interacción o relación respaldada; use null si no existe evidencia.';
    expect(isParticipationNullFeedback(feedback)).toBe(true);
    context.getMutable().hypotheses.push({
      findingId: 'code-participation',
      finding: {
        kind: 'hypothesis',
        id: 'code-participation',
        field: 'participation',
        text: 'La función recibe el parámetro val como entrada.',
        evidenceRefs: [evidenceId],
        epistemicStatus: 'hypothesis',
      },
      status: 'RevisionRequested',
      specialistId: 'code',
      contributionId: 'c-p',
      history: [{ status: 'RevisionRequested', atVersion: 1 }],
      reviewRounds: 1,
      reviewFeedback: feedback,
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
        (t) =>
          t.kind === 'revise_finding' &&
          t.targetFindingId === 'code-participation',
      ),
    ).toBe(false);
  });

  it('4. unchanged revise text terminates without looping', async () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const evidenceId = seed.authorizedIds.evidenceIds[0]!;
    const priorText =
      'texto previo suficiente para no ser trivial en la revisión.';
    const context = createReasoningContext({
      executionId: 'unchanged-revise',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits({ maxModelCalls: 8 }),
    });
    context.getMutable().executionState.specialists.push(
      {
        specialistId: 'dependency',
        taskId: 'dep-initial',
        status: 'completed',
        modelCalls: 0,
        estimatedTokens: 0,
        latencyMs: 0,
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
      findingId: 'code-behavior',
      finding: {
        kind: 'hypothesis',
        id: 'code-behavior',
        field: 'behavior',
        text: priorText,
        evidenceRefs: [evidenceId],
        epistemicStatus: 'hypothesis',
      },
      status: 'RevisionRequested',
      specialistId: 'code',
      contributionId: 'c0',
      history: [{ status: 'RevisionRequested', atVersion: 1 }],
      reviewRounds: 1,
      reviewFeedback: 'añade ramas',
    });

    let reviseCalls = 0;
    const sticky: Specialist = {
      id: 'code',
      capabilities: ['code'],
      canHandle(task: SpecialistTask) {
        return task.kind === 'revise_finding' || task.kind === 'analyze_code';
      },
      async execute(
        task: SpecialistTask,
        ctx: ReadonlySharedReasoningContext,
      ): Promise<AgentContribution> {
        if (task.kind === 'revise_finding') reviseCalls += 1;
        return {
          contributionId: `same-${reviseCalls}`,
          specialistId: 'code',
          snapshotId: ctx.snapshotId,
          basedOnVersion: ctx.contextVersion,
          findings: [
            {
              kind: 'hypothesis',
              id: 'code-behavior',
              field: 'behavior',
              text: priorText,
              evidenceRefs: [evidenceId],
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
            estimatedTokens: 4,
          },
        };
      },
    };

    const registry = new SpecialistRegistry();
    registry.register(sticky);
    registerReviewer(registry);

    const result = await new ReasoningSupervisor().run({
      operation: 'explain',
      noModel: false,
      context,
      registry,
      limits: resolveLimits({
        maxModelCalls: 8,
        maxReviewRounds: 2,
        executionTimeoutMs: 5_000,
        specialistTimeoutMs: 2_000,
      }),
    });

    expect(reviseCalls).toBeLessThanOrEqual(2);
    expect(result.metrics.duplicateRevisionsAvoided).toBeGreaterThanOrEqual(1);
    expect(
      context
        .getMutable()
        .hypotheses.find((h) => h.findingId === 'code-behavior')?.status,
    ).toBe('Rejected');
  });

  it('5. partially valid hypothesis publishes after review', async () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const evidenceId = seed.authorizedIds.evidenceIds[0]!;
    const facts: SemanticFacts = {
      symbolId: 'compileTrust',
      sourceRange: { filePath: 'lib/utils.js', startLine: 8, endLine: 27 },
      parameters: [{ name: 'val' }],
      branches: [
        {
          kind: 'if',
          conditionText: "typeof val === 'function'",
          startLine: 9,
          endLine: 9,
        },
        {
          kind: 'if',
          conditionText: 'val === true',
          startLine: 11,
          endLine: 14,
        },
      ],
      returns: [
        {
          kind: 'external_call',
          text: 'proxyaddr.compile(val || [])',
          callee: 'proxyaddr.compile',
          startLine: 27,
          endLine: 27,
        },
      ],
      calls: [
        {
          callee: 'proxyaddr.compile',
          argumentTexts: ['val || []'],
          startLine: 27,
          endLine: 27,
        },
      ],
      transformations: [],
      limitations: [],
    };
    const context = createReasoningContext({
      executionId: 'partial-accept',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: { ...seed, semanticFacts: facts },
      budget: resolveLimits({ maxModelCalls: 2 }),
    });
    context.getMutable().executionState.specialists.push(
      {
        specialistId: 'dependency',
        taskId: 'dep-initial',
        status: 'completed',
        modelCalls: 0,
        estimatedTokens: 0,
        latencyMs: 0,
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
      findingId: 'code-behavior',
      finding: {
        kind: 'hypothesis',
        id: 'code-behavior',
        field: 'behavior',
        text:
          "Si typeof val === 'function' retorna val; si val === true crea una función; delega en proxyaddr.compile con incertidumbre.",
        evidenceRefs: [evidenceId],
        epistemicStatus: 'hypothesis',
      },
      status: 'Proposed',
      specialistId: 'code',
      contributionId: 'c1',
      history: [{ status: 'Proposed', atVersion: 2 }],
      reviewRounds: 0,
    });
    context.getMutable().reviewedContextVersion = 0;

    const registry = new SpecialistRegistry();
    registerReviewer(registry);

    await new ReasoningSupervisor().run({
      operation: 'explain',
      noModel: false,
      context,
      registry,
      limits: resolveLimits({
        maxModelCalls: 2,
        maxReviewRounds: 2,
        executionTimeoutMs: 5_000,
        specialistTimeoutMs: 2_000,
      }),
    });

    const accepted = publishableEntries(context.getMutable().hypotheses);
    expect(accepted.length).toBeGreaterThanOrEqual(1);
    const adapted = adaptContextToInferred(context, {
      rationale: null,
      authorizedIds: {
        nodeIds: new Set(seed.authorizedIds.nodeIds),
        edgeIds: new Set(seed.authorizedIds.edgeIds),
        evidenceIds: new Set(seed.authorizedIds.evidenceIds),
      },
      authorizedRelations: seed.authorizedRelations.map((r) => ({
        ...r,
        type: r.type as EdgeType,
      })),
    });
    expect(adapted.inferred?.behavior?.text.length).toBeGreaterThan(10);
  });

  it('6. no valid hypotheses yields explicit coverage limitation without inventing content', async () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const evidenceId = seed.authorizedIds.evidenceIds[0]!;
    const facts: SemanticFacts = {
      symbolId: 'n',
      sourceRange: { filePath: 'f.js', startLine: 1 },
      parameters: [{ name: 'val' }],
      branches: [
        {
          kind: 'if',
          conditionText: "typeof val === 'function'",
          startLine: 2,
          endLine: 2,
        },
        {
          kind: 'if',
          conditionText: 'val === true',
          startLine: 3,
          endLine: 3,
        },
      ],
      returns: [
        {
          kind: 'external_call',
          text: 'proxyaddr.compile(val)',
          callee: 'proxyaddr.compile',
          startLine: 4,
          endLine: 4,
        },
      ],
      calls: [],
      transformations: [],
      limitations: [],
    };
    const context = createReasoningContext({
      executionId: 'no-valid',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: { ...seed, semanticFacts: facts },
      budget: resolveLimits({ maxModelCalls: 2 }),
    });
    context.getMutable().executionState.specialists.push(
      {
        specialistId: 'dependency',
        taskId: 'dep-initial',
        status: 'completed',
        modelCalls: 0,
        estimatedTokens: 0,
        latencyMs: 0,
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
      findingId: 'code-behavior',
      finding: {
        kind: 'hypothesis',
        id: 'code-behavior',
        field: 'behavior',
        text: 'La función se invoca con un valor de entrada.',
        evidenceRefs: [evidenceId],
        epistemicStatus: 'hypothesis',
      },
      status: 'Proposed',
      specialistId: 'code',
      contributionId: 'c-weak',
      history: [{ status: 'Proposed', atVersion: 2 }],
      reviewRounds: 0,
    });
    context.getMutable().reviewedContextVersion = 0;

    const registry = new SpecialistRegistry();
    registerReviewer(registry);

    await new ReasoningSupervisor().run({
      operation: 'explain',
      noModel: false,
      context,
      registry,
      limits: resolveLimits({
        maxModelCalls: 2,
        maxReviewRounds: 2,
        executionTimeoutMs: 5_000,
        specialistTimeoutMs: 2_000,
      }),
    });

    const adapted = adaptContextToInferred(context, {
      rationale: null,
      authorizedIds: {
        nodeIds: new Set(seed.authorizedIds.nodeIds),
        edgeIds: new Set(seed.authorizedIds.edgeIds),
        evidenceIds: new Set(seed.authorizedIds.evidenceIds),
      },
      authorizedRelations: seed.authorizedRelations.map((r) => ({
        ...r,
        type: r.type as EdgeType,
      })),
    });
    expect(adapted.inferred?.behavior ?? null).toBeNull();
    expect(adapted.inferred?.responsibility ?? null).toBeNull();
    expect(publishableEntries(context.getMutable().hypotheses)).toHaveLength(0);
    expect(
      adapted.limitations.some((l) => l.code === 'INSUFFICIENT_COVERAGE'),
    ).toBe(true);
  });
});
