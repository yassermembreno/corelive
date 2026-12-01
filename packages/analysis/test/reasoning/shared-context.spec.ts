import { describe, expect, it } from 'vitest';

import { ContributionMerger } from '../../src/reasoning/contribution-merger.js';
import {
  applyReviewDecision,
  createLedgerEntry,
  markUnderReview,
  publishableEntries,
} from '../../src/reasoning/reasoning-ledger.js';
import { createReasoningContext } from '../../src/reasoning/shared-reasoning-context.js';
import {
  DeterministicPlanningStrategy,
  taskIdempotencyKey,
} from '../../src/reasoning/execution-policy.js';
import { SpecialistRegistry } from '../../src/reasoning/specialist-registry.js';
import type {
  AgentContribution,
  Specialist,
} from '../../src/reasoning/index.js';
import { resolveLimits } from '../../src/contracts/limits.js';

function seedContext(snapshotId = 'snap-1') {
  return createReasoningContext({
    executionId: 'exec-1',
    snapshotId,
    observedFacts: {
      nodeId: 'n1',
      nodeName: 'gamma',
      relations: [
        {
          edgeId: 'e1',
          sourceId: 'n2',
          targetId: 'n1',
          type: 'CALLS',
          evidenceIds: ['ev1'],
        },
      ],
      evidenceIds: ['ev1', 'n1'],
    },
    evidenceRegistry: [
      { id: 'ev1', edgeId: 'e1' },
      { id: 'e1', edgeId: 'e1' },
      { id: 'n1' },
      { id: 'n2' },
    ],
    budget: resolveLimits(),
  });
}

function contrib(
  partial: Partial<AgentContribution> &
    Pick<AgentContribution, 'basedOnVersion' | 'findings'>,
): AgentContribution {
  return {
    contributionId: partial.contributionId ?? 'c1',
    specialistId: partial.specialistId ?? 'dependency',
    snapshotId: partial.snapshotId ?? 'snap-1',
    basedOnVersion: partial.basedOnVersion,
    findings: partial.findings,
    evidenceRefs: partial.evidenceRefs ?? [],
    openQuestions: partial.openQuestions ?? [],
    limitations: partial.limitations ?? [],
    execution: partial.execution ?? {
      status: 'ok',
      latencyMs: 1,
      modelCalls: 0,
      estimatedTokens: 0,
    },
  };
}

describe('SharedReasoningContext', () => {
  it('initializes with version 0 and immutable observed facts', () => {
    const ctx = seedContext();
    expect(ctx.contextVersion).toBe(0);
    expect(ctx.snapshotId).toBe('snap-1');
    const view = ctx.view();
    expect(view.observedFacts.nodeId).toBe('n1');
    expect(view.evidenceRegistry.has('ev1')).toBe(true);
  });

  it('isolates contexts by snapshot id', () => {
    const a = seedContext('snap-a');
    const b = seedContext('snap-b');
    expect(a.snapshotId).not.toBe(b.snapshotId);
  });

  it('returns frozen views per version', () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();
    const v0 = ctx.viewAt(0);
    expect(v0?.contextVersion).toBe(0);

    const result = merger.mergeSync(
      ctx,
      contrib({
        basedOnVersion: 0,
        findings: [
          {
            kind: 'relation',
            id: 'f1',
            subjectId: 'n2',
            predicate: 'CALLS',
            objectId: 'n1',
            evidenceRefs: ['e1'],
            epistemicStatus: 'fact',
          },
        ],
      }),
    );
    expect(result.ok).toBe(true);
    expect(ctx.contextVersion).toBe(1);
    expect(ctx.viewAt(0)?.claims).toHaveLength(0);
    expect(ctx.viewAt(1)?.claims).toHaveLength(1);
  });
});

describe('ContributionMerger', () => {
  it('rejects version conflicts', () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();
    const result = merger.mergeSync(
      ctx,
      contrib({
        basedOnVersion: 99,
        findings: [],
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('VERSION_CONFLICT');
  });

  it('rejects snapshot mismatches', () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();
    const result = merger.mergeSync(
      ctx,
      contrib({
        basedOnVersion: 0,
        snapshotId: 'other',
        findings: [],
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('SNAPSHOT_MISMATCH');
  });

  it('rejects invalid evidence ids', () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();
    const result = merger.mergeSync(
      ctx,
      contrib({
        basedOnVersion: 0,
        findings: [
          {
            kind: 'relation',
            id: 'f1',
            subjectId: 'n2',
            predicate: 'CALLS',
            objectId: 'n1',
            evidenceRefs: ['missing-ev'],
            epistemicStatus: 'fact',
          },
        ],
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('INVALID_EVIDENCE');
  });

  it('deduplicates identical findings on second merge', () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();
    const finding = {
      kind: 'relation' as const,
      id: 'f1',
      subjectId: 'n2',
      predicate: 'CALLS' as const,
      objectId: 'n1',
      evidenceRefs: ['e1'],
      epistemicStatus: 'fact' as const,
    };
    expect(
      merger.mergeSync(ctx, contrib({ basedOnVersion: 0, findings: [finding] }))
        .ok,
    ).toBe(true);
    const second = merger.mergeSync(
      ctx,
      contrib({
        contributionId: 'c2',
        basedOnVersion: 1,
        findings: [{ ...finding, id: 'f2' }],
      }),
    );
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.acceptedFindingIds).toHaveLength(0);
      expect(second.rejectedReasons[0]).toMatch(/Duplicate/);
    }
    expect(ctx.getMutable().claims).toHaveLength(1);
  });

  it('detects contradictions', () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();
    merger.mergeSync(
      ctx,
      contrib({
        basedOnVersion: 0,
        findings: [
          {
            kind: 'relation',
            id: 'f1',
            subjectId: 'n2',
            predicate: 'CALLS',
            objectId: 'n1',
            evidenceRefs: ['e1'],
            epistemicStatus: 'fact',
          },
        ],
      }),
    );
    const result = merger.mergeSync(
      ctx,
      contrib({
        contributionId: 'c2',
        basedOnVersion: 1,
        findings: [
          {
            kind: 'relation',
            id: 'f2',
            subjectId: 'n1',
            predicate: 'CALLS',
            objectId: 'n2',
            evidenceRefs: ['e1'],
            epistemicStatus: 'fact',
          },
        ],
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('CONTRADICTION');
  });
});

describe('reasoning ledger', () => {
  it('keeps history and refuses self-acceptance', () => {
    const entry = createLedgerEntry({
      finding: {
        kind: 'hypothesis',
        id: 'h1',
        text: 'does X',
        evidenceRefs: ['n1'],
        epistemicStatus: 'hypothesis',
        field: 'behavior',
      },
      specialistId: 'code',
      contributionId: 'c1',
      atVersion: 0,
    });
    const under = markUnderReview(entry, 1, 'evidence-reviewer');
    expect(under.status).toBe('UnderReview');

    const selfAccept = applyReviewDecision(under, {
      findingId: 'h1',
      nextStatus: 'Accepted',
      reason: 'ok',
      reviewerId: 'code',
      atVersion: 1,
    });
    expect(selfAccept.ok).toBe(false);

    const accepted = applyReviewDecision(under, {
      findingId: 'h1',
      nextStatus: 'Accepted',
      reason: 'validated',
      reviewerId: 'evidence-reviewer',
      atVersion: 1,
    });
    expect(accepted.ok).toBe(true);
    if (accepted.ok) {
      expect(accepted.entry.status).toBe('Accepted');
      expect(accepted.entry.history.map((h) => h.status)).toEqual([
        'Proposed',
        'UnderReview',
        'Accepted',
      ]);
      expect(publishableEntries([accepted.entry])).toHaveLength(1);
    }
  });

  it('rejects after exhausting review rounds', () => {
    let entry = createLedgerEntry({
      finding: {
        kind: 'relation',
        id: 'f1',
        subjectId: 'n2',
        predicate: 'CALLS',
        objectId: 'n1',
        evidenceRefs: ['e1'],
        epistemicStatus: 'fact',
      },
      specialistId: 'dependency',
      contributionId: 'c1',
      atVersion: 0,
    });
    // Round 1: Proposed → UnderReview → RevisionRequested
    entry = markUnderReview(entry, 0, 'evidence-reviewer');
    let r = applyReviewDecision(
      entry,
      {
        findingId: 'f1',
        nextStatus: 'RevisionRequested',
        reason: 'fix 0',
        reviewerId: 'evidence-reviewer',
        atVersion: 1,
      },
      { maxReviewRounds: 2 },
    );
    expect(r.ok).toBe(true);
    if (r.ok) entry = r.entry;
    expect(entry.reviewRounds).toBe(1);

    // Specialist revises → Revised → UnderReview → RevisionRequested (round 2)
    entry = {
      ...entry,
      status: 'Revised',
      history: [
        ...entry.history,
        { status: 'Revised', atVersion: 2, reviewerId: 'dependency' },
      ],
    };
    entry = markUnderReview(entry, 2, 'evidence-reviewer');
    r = applyReviewDecision(
      entry,
      {
        findingId: 'f1',
        nextStatus: 'RevisionRequested',
        reason: 'fix 1',
        reviewerId: 'evidence-reviewer',
        atVersion: 3,
      },
      { maxReviewRounds: 2 },
    );
    expect(r.ok).toBe(true);
    if (r.ok) entry = r.entry;
    expect(entry.reviewRounds).toBe(2);

    // Round 3 request exceeds max → Rejected
    entry = {
      ...entry,
      status: 'Revised',
      history: [
        ...entry.history,
        { status: 'Revised', atVersion: 4, reviewerId: 'dependency' },
      ],
    };
    entry = markUnderReview(entry, 4, 'evidence-reviewer');
    const last = applyReviewDecision(
      entry,
      {
        findingId: 'f1',
        nextStatus: 'RevisionRequested',
        reason: 'fix again',
        reviewerId: 'evidence-reviewer',
        atVersion: 5,
      },
      { maxReviewRounds: 2 },
    );
    expect(last.ok).toBe(true);
    if (last.ok) {
      expect(last.entry.status).toBe('Rejected');
      expect(publishableEntries([last.entry])).toHaveLength(0);
    }
  });
});

describe('SpecialistRegistry and planning', () => {
  it('selects specialists by capability without class names', () => {
    const registry = new SpecialistRegistry();
    const dep: Specialist = {
      id: 'dependency',
      capabilities: ['dependency'],
      canHandle: (task) => task.kind === 'analyze_dependencies',
      async execute() {
        throw new Error('not used');
      },
    };
    registry.register(dep);
    const ctx = seedContext().view();
    const selected = registry.selectForTask(
      {
        taskId: 't1',
        kind: 'analyze_dependencies',
        requiredCapabilities: ['dependency'],
        dependsOn: [],
      },
      ctx,
    );
    expect(selected.map((s) => s.id)).toEqual(['dependency']);
  });

  it('plans no specialists for query and respects budgets', () => {
    const strategy = new DeterministicPlanningStrategy();
    const ctx = seedContext();
    const queryPlan = strategy.plan({
      operation: 'query',
      noModel: false,
      context: ctx.view(),
      availableCapabilities: ['dependency', 'code'],
      limits: resolveLimits(),
    });
    expect(queryPlan.done).toBe(true);
    expect(queryPlan.tasks).toHaveLength(0);
    expect(queryPlan.reason).toBe('query_no_specialists');

    ctx.getMutable().executionState.budget.modelCallsUsed = 6;
    const exhausted = strategy.plan({
      operation: 'explain',
      noModel: false,
      context: ctx.view(),
      availableCapabilities: ['dependency', 'code', 'evidence_review'],
      limits: resolveLimits(),
    });
    expect(exhausted.reason).toBe('budget_exhausted');
  });

  it('builds stable idempotency keys', () => {
    const a = taskIdempotencyKey({
      specialistId: 'code',
      taskId: 'revise-f1',
      basedOnVersion: 2,
      feedback: 'fix refs',
    });
    const b = taskIdempotencyKey({
      specialistId: 'code',
      taskId: 'revise-f1',
      basedOnVersion: 2,
      feedback: 'fix refs',
    });
    expect(a).toBe(b);
  });
});
