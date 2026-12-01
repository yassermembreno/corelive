import { describe, expect, it } from 'vitest';

import { ContributionMerger } from '../src/reasoning/contribution-merger.js';
import { createReasoningContext } from '../src/reasoning/shared-reasoning-context.js';
import { resolveLimits } from '../src/contracts/limits.js';

function seedContext() {
  return createReasoningContext({
    executionId: 'merger-extra',
    snapshotId: 'snap',
    observedFacts: {
      nodeId: 'n1',
      nodeName: 'gamma',
      relations: [],
      evidenceIds: ['ev1', 'e1', 'n1', 'n2'],
    },
    evidenceRegistry: [
      { id: 'ev1' },
      { id: 'e1' },
      { id: 'n1' },
      { id: 'n2' },
    ],
    budget: resolveLimits(),
  });
}

describe('ContributionMerger edge cases', () => {
  it('rejects evidence refs attached to contribution metadata', () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();
    const result = merger.mergeSync(ctx, {
      contributionId: 'c-meta-ev',
      specialistId: 'dependency',
      snapshotId: 'snap',
      basedOnVersion: 0,
      findings: [
        {
          kind: 'relation',
          id: 'f-meta',
          subjectId: 'n2',
          predicate: 'CALLS',
          objectId: 'n1',
          evidenceRefs: ['e1'],
          epistemicStatus: 'fact',
        },
      ],
      evidenceRefs: [{ edgeId: 'ghost-edge', evidenceId: 'ghost-ev' }],
      openQuestions: [],
      limitations: [],
      execution: {
        status: 'ok',
        latencyMs: 1,
        modelCalls: 0,
        estimatedTokens: 0,
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('INVALID_EVIDENCE');
  });

  it('rejects contributions that attempt to mutate observed facts', () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();
    const result = merger.mergeSync(ctx, {
      contributionId: 'c-obs',
      specialistId: 'dependency',
      snapshotId: 'snap',
      basedOnVersion: 0,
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
      observedFacts: { hacked: true },
    } as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('OBSERVED_FACTS_MUTATION');
  });

  it('rejects replaying a previously rejected finding key', () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();
    const finding = {
      kind: 'relation' as const,
      id: 'f-replay',
      subjectId: 'n2',
      predicate: 'CALLS' as const,
      objectId: 'n1',
      evidenceRefs: ['e1'],
      epistemicStatus: 'fact' as const,
    };
    ctx.getMutable().claims.push({
      findingId: 'f-replay',
      finding,
      status: 'Rejected',
      specialistId: 'dependency',
      contributionId: 'c0',
      history: [{ status: 'Rejected', atVersion: 0 }],
      reviewRounds: 0,
    });

    const result = merger.mergeSync(ctx, {
      contributionId: 'c-replay',
      specialistId: 'dependency',
      snapshotId: 'snap',
      basedOnVersion: 0,
      findings: [{ ...finding, id: 'f-replay-2' }],
      evidenceRefs: [],
      openQuestions: [],
      limitations: [],
      execution: {
        status: 'ok',
        latencyMs: 1,
        modelCalls: 0,
        estimatedTokens: 0,
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('REJECTED_REPLAY');
  });
  it('rejects contradictions within a single contribution', () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();
    const result = merger.mergeSync(ctx, {
      contributionId: 'c-multi',
      specialistId: 'dependency',
      snapshotId: 'snap',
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
      evidenceRefs: [],
      openQuestions: [],
      limitations: [],
      execution: {
        status: 'ok',
        latencyMs: 1,
        modelCalls: 0,
        estimatedTokens: 0,
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('CONTRADICTION');
  });

  it('rebases stale contributions onto the current context version', async () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();
    const first = merger.mergeSync(ctx, {
      contributionId: 'c1',
      specialistId: 'dependency',
      snapshotId: 'snap',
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
      evidenceRefs: [],
      openQuestions: [],
      limitations: [],
      execution: {
        status: 'ok',
        latencyMs: 1,
        modelCalls: 0,
        estimatedTokens: 0,
      },
    });
    expect(first.ok).toBe(true);

    const rebased = await merger.merge(ctx, {
      contributionId: 'c2',
      specialistId: 'code',
      snapshotId: 'snap',
      basedOnVersion: 0,
      originalBasedOnVersion: 0,
      findings: [
        {
          kind: 'hypothesis',
          id: 'h2',
          field: 'behavior',
          text: 'Describe entradas heterogéneas con ramas y retornos visibles.',
          evidenceRefs: ['ev1'],
          epistemicStatus: 'hypothesis',
        },
      ],
      evidenceRefs: [],
      openQuestions: [],
      limitations: [],
      execution: {
        status: 'ok',
        latencyMs: 1,
        modelCalls: 0,
        estimatedTokens: 0,
      },
    });
    expect(rebased.ok).toBe(true);
    if (rebased.ok) expect(rebased.rebased).toBe(true);
  });

  it('creates a revision entry when prior is unknown', () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();
    const result = merger.mergeSync(ctx, {
      contributionId: 'c-revise',
      specialistId: 'code',
      snapshotId: 'snap',
      basedOnVersion: 0,
      findings: [
        {
          kind: 'hypothesis',
          id: 'h-rev',
          field: 'behavior',
          text: 'Hipótesis revisada con detalle suficiente para pasar heurísticas.',
          evidenceRefs: ['ev1'],
          epistemicStatus: 'hypothesis',
          revisesId: 'missing-parent',
        },
      ],
      evidenceRefs: [],
      openQuestions: [],
      limitations: [],
      execution: {
        status: 'ok',
        latencyMs: 1,
        modelCalls: 0,
        estimatedTokens: 0,
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(ctx.getMutable().hypotheses[0]?.finding.id).toBe('h-rev');
      expect(ctx.getMutable().hypotheses[0]?.finding.revisesId).toBe(
        'missing-parent',
      );
    }
  });


  it('does not mutate execution budget counters on successful merge', () => {
    const ctx = seedContext();
    const beforeCalls = ctx.getMutable().executionState.budget.modelCallsUsed;
    const beforeTokens =
      ctx.getMutable().executionState.budget.estimatedTokensUsed;
    const merger = new ContributionMerger();
    const result = merger.mergeSync(ctx, {
      contributionId: 'c-budget',
      specialistId: 'dependency',
      snapshotId: 'snap',
      basedOnVersion: 0,
      findings: [
        {
          kind: 'relation',
          id: 'f-budget',
          subjectId: 'n2',
          predicate: 'CALLS',
          objectId: 'n1',
          evidenceRefs: ['e1'],
          epistemicStatus: 'fact',
        },
      ],
      evidenceRefs: [],
      openQuestions: [],
      limitations: [],
      execution: {
        status: 'ok',
        latencyMs: 1,
        modelCalls: 3,
        estimatedTokens: 99,
      },
    });
    expect(result.ok).toBe(true);
    expect(ctx.getMutable().executionState.budget.modelCallsUsed).toBe(
      beforeCalls,
    );
    expect(ctx.getMutable().executionState.budget.estimatedTokensUsed).toBe(
      beforeTokens,
    );
  });

});
