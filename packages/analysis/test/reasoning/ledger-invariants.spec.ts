import { describe, expect, it } from 'vitest';

import { ContributionMerger } from '../../src/reasoning/contribution-merger.js';
import {
  applyReviewDecision,
  createLedgerEntry,
  entriesNeedingRevision,
  markRevised,
  markSuperseded,
  markUnderReview,
  publishableEntries,
  rejectLedgerEntry,
} from '../../src/reasoning/reasoning-ledger.js';
import { createReasoningContext } from '../../src/reasoning/shared-reasoning-context.js';
import { applyReviewDecisionsToContext } from '../../src/reasoning/specialists/evidence-reviewer.js';
import type {
  AgentContribution,
  HypothesisFinding,
  LedgerEntry,
} from '../../src/reasoning/types.js';
import { resolveLimits } from '../../src/contracts/limits.js';

function hypo(
  id: string,
  field: HypothesisFinding['field'],
  text: string,
  revisesId?: string,
): HypothesisFinding {
  return {
    kind: 'hypothesis',
    id,
    field,
    text,
    evidenceRefs: ['ev1'],
    epistemicStatus: 'hypothesis',
    revisesId,
  };
}

function contribution(
  findings: HypothesisFinding[],
  basedOnVersion: number,
  contributionId: string,
): AgentContribution {
  return {
    contributionId,
    specialistId: 'code',
    snapshotId: 'snap',
    basedOnVersion,
    findings,
    evidenceRefs: [],
    openQuestions: [],
    limitations: [],
    execution: {
      status: 'ok',
      latencyMs: 1,
      modelCalls: 1,
      estimatedTokens: 10,
    },
  };
}

function seedContext() {
  return createReasoningContext({
    executionId: 'ledger-inv',
    snapshotId: 'snap',
    observedFacts: {
      nodeId: 'n1',
      nodeName: 'fn',
      relations: [],
      evidenceIds: ['ev1', 'n1'],
    },
    evidenceRegistry: [{ id: 'ev1' }, { id: 'n1' }],
    budget: resolveLimits({ maxReviewRounds: 2 }),
  });
}

function baseEntry(
  id = 'h1',
  field: HypothesisFinding['field'] = 'behavior',
): LedgerEntry {
  return createLedgerEntry({
    finding: hypo(id, field, 'Texto inicial con suficiente detalle observable.'),
    specialistId: 'code',
    contributionId: 'c1',
    atVersion: 0,
  });
}

describe('T2 ledger transition invariants', () => {
  it('allows Proposed → Accepted', () => {
    const result = applyReviewDecision(baseEntry(), {
      findingId: 'h1',
      nextStatus: 'Accepted',
      reason: 'ok',
      reviewerId: 'evidence-reviewer',
      atVersion: 1,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.entry.status).toBe('Accepted');
  });

  it('allows Proposed → RevisionRequested', () => {
    const result = applyReviewDecision(baseEntry(), {
      findingId: 'h1',
      nextStatus: 'RevisionRequested',
      reason: 'fix',
      reviewerId: 'evidence-reviewer',
      atVersion: 1,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.entry.status).toBe('RevisionRequested');
      expect(result.entry.reviewRounds).toBe(1);
    }
  });

  it('allows RevisionRequested → Revised via markRevised + markSuperseded', () => {
    const prior = applyReviewDecision(baseEntry('h1'), {
      findingId: 'h1',
      nextStatus: 'RevisionRequested',
      reason: 'fix',
      reviewerId: 'evidence-reviewer',
      atVersion: 1,
    });
    expect(prior.ok).toBe(true);
    if (!prior.ok) return;

    const nextFinding = hypo(
      'h2',
      'behavior',
      'Texto revisado con suficiente detalle observable.',
      'h1',
    );
    const superseded = markSuperseded(prior.entry, 2, 'code', 'h2');
    expect(superseded.status).toBe('Superseded');
    const revised = markRevised(prior.entry, nextFinding, 'c2', 'code', 2);
    expect(revised.status).toBe('Revised');
    expect(revised.findingId).toBe('h2');
    expect(revised.revisionOf).toBe('h1');
  });

  it('allows Revised → Accepted and Revised → RevisionRequested', () => {
    const revised: LedgerEntry = {
      ...baseEntry('h2'),
      status: 'Revised',
      revisionOf: 'h1',
      reviewRounds: 1,
    };
    const accepted = applyReviewDecision(revised, {
      findingId: 'h2',
      nextStatus: 'Accepted',
      reason: 'ok',
      reviewerId: 'evidence-reviewer',
      atVersion: 3,
    });
    expect(accepted.ok).toBe(true);
    if (accepted.ok) expect(accepted.entry.status).toBe('Accepted');

    const again = applyReviewDecision(revised, {
      findingId: 'h2',
      nextStatus: 'RevisionRequested',
      reason: 'again',
      reviewerId: 'evidence-reviewer',
      atVersion: 3,
    });
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.entry.status).toBe('RevisionRequested');
  });

  it('rejects when review rounds are exhausted → Rejected', () => {
    const tired: LedgerEntry = {
      ...baseEntry(),
      reviewRounds: 2,
      status: 'Revised',
    };
    const result = applyReviewDecision(
      tired,
      {
        findingId: 'h1',
        nextStatus: 'RevisionRequested',
        reason: 'again',
        reviewerId: 'evidence-reviewer',
        atVersion: 4,
      },
      { maxReviewRounds: 2 },
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.entry.status).toBe('Rejected');
  });

  it('valid replacement marks prior as Superseded', () => {
    const prior = baseEntry('h1');
    const superseded = markSuperseded(prior, 1, 'code', 'h2');
    expect(superseded.status).toBe('Superseded');
    expect(publishableEntries([superseded])).toHaveLength(0);
    expect(entriesNeedingRevision([superseded], 2)).toHaveLength(0);
  });

  it('refuses to accept a historical (Superseded) version', () => {
    const hist: LedgerEntry = {
      ...baseEntry('h1'),
      status: 'Superseded',
    };
    const result = applyReviewDecision(hist, {
      findingId: 'h1',
      nextStatus: 'Accepted',
      reason: 'nope',
      reviewerId: 'evidence-reviewer',
      atVersion: 5,
    });
    expect(result.ok).toBe(false);
  });

  it('refuses to review a Rejected version', () => {
    const rejected = rejectLedgerEntry(baseEntry(), {
      reason: 'bad',
      reviewerId: 'evidence-reviewer',
      atVersion: 1,
    });
    expect(rejected.status).toBe('Rejected');
    const result = applyReviewDecision(rejected, {
      findingId: 'h1',
      nextStatus: 'RevisionRequested',
      reason: 'retry',
      reviewerId: 'evidence-reviewer',
      atVersion: 2,
    });
    expect(result.ok).toBe(false);
  });

  it('rejects replacing a nonexistent finding via revisesId', () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();
    const result = merger.mergeSync(
      ctx,
      contribution(
        [
          hypo(
            'h-new',
            'behavior',
            'Revision of missing prior with enough text.',
            'does-not-exist',
          ),
        ],
        0,
        'c-missing',
      ),
    );
    expect(result.ok).toBe(false);
  });

  it('rejects replacing a finding of a different field', () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();
    const m1 = merger.mergeSync(
      ctx,
      contribution(
        [hypo('code-behavior', 'behavior', 'Behavior text with enough length.')],
        0,
        'c1',
      ),
    );
    expect(m1.ok).toBe(true);

    const after = applyReviewDecisionsToContext(
      ctx.getMutable().claims,
      ctx.getMutable().hypotheses,
      [
        {
          findingId: 'code-behavior',
          status: 'RevisionRequested',
          reason: 'fix',
        },
      ],
      'evidence-reviewer',
      ctx.contextVersion,
      2,
    );
    ctx.getMutable().claims = after.claims;
    ctx.getMutable().hypotheses = after.hypotheses;

    const result = merger.mergeSync(
      ctx,
      contribution(
        [
          hypo(
            'code-responsibility',
            'responsibility',
            'Responsibility text that wrongly revises behavior.',
            'code-behavior',
          ),
        ],
        ctx.contextVersion,
        'c2',
      ),
    );
    expect(result.ok).toBe(false);
  });

  it('rejects repeating an already-integrated revision', () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();
    merger.mergeSync(
      ctx,
      contribution(
        [hypo('h1', 'behavior', 'First version with enough length here.')],
        0,
        'c1',
      ),
    );
    const after = applyReviewDecisionsToContext(
      ctx.getMutable().claims,
      ctx.getMutable().hypotheses,
      [
        {
          findingId: 'h1',
          status: 'RevisionRequested',
          reason: 'fix',
        },
      ],
      'evidence-reviewer',
      ctx.contextVersion,
      2,
    );
    ctx.getMutable().claims = after.claims;
    ctx.getMutable().hypotheses = after.hypotheses;

    const m2 = merger.mergeSync(
      ctx,
      contribution(
        [
          hypo(
            'h2',
            'behavior',
            'Second version with enough length here.',
            'h1',
          ),
        ],
        ctx.contextVersion,
        'c2',
      ),
    );
    expect(m2.ok).toBe(true);

    // Replaying the same revision of already-superseded h1 must fail
    const replay = merger.mergeSync(
      ctx,
      contribution(
        [
          hypo(
            'h2-again',
            'behavior',
            'Replay of already integrated revision text.',
            'h1',
          ),
        ],
        ctx.contextVersion,
        'c3',
      ),
    );
    expect(replay.ok).toBe(false);
  });

  it('does not treat Proposed findings as publishable without independent review', () => {
    const proposed = baseEntry();
    expect(publishableEntries([proposed])).toHaveLength(0);
    const under = markUnderReview(proposed, 1, 'evidence-reviewer');
    expect(publishableEntries([under])).toHaveLength(0);
  });

  it('rejects revise when prior is Accepted (not RevisionRequested)', () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();
    merger.mergeSync(
      ctx,
      contribution(
        [hypo('h1', 'behavior', 'Accepted head with enough length here.')],
        0,
        'c1',
      ),
    );
    const after = applyReviewDecisionsToContext(
      ctx.getMutable().claims,
      ctx.getMutable().hypotheses,
      [
        {
          findingId: ctx.getMutable().hypotheses[0]!.findingId,
          status: 'Accepted',
          reason: 'ok',
        },
      ],
      'evidence-reviewer',
      ctx.contextVersion,
      2,
    );
    ctx.getMutable().claims = after.claims;
    ctx.getMutable().hypotheses = after.hypotheses;

    const result = merger.mergeSync(
      ctx,
      contribution(
        [
          hypo(
            'h2',
            'behavior',
            'Should not revise an already accepted head.',
            ctx.getMutable().hypotheses[0]!.findingId,
          ),
        ],
        ctx.contextVersion,
        'c2',
      ),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('INVALID_REVISE_TARGET');
  });

  it('rejects revise when prior was Rejected', () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();
    merger.mergeSync(
      ctx,
      contribution(
        [hypo('h1', 'behavior', 'Soon rejected text with enough length.')],
        0,
        'c1',
      ),
    );
    ctx.getMutable().hypotheses[0] = rejectLedgerEntry(
      ctx.getMutable().hypotheses[0]!,
      {
        reason: 'bad',
        reviewerId: 'evidence-reviewer',
        atVersion: 1,
      },
    );
    const result = merger.mergeSync(
      ctx,
      contribution(
        [
          hypo(
            'h2',
            'behavior',
            'Cannot revise a rejected finding at all.',
            'h1',
          ),
        ],
        ctx.contextVersion,
        'c2',
      ),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('ALREADY_REVISED');
  });

  it('enforces a single active version per logical field identity', () => {
    const ctx = seedContext();
    const merger = new ContributionMerger();

    // Simulate production collision: same id for two successive revisions
    merger.mergeSync(
      ctx,
      contribution(
        [hypo('code-behavior', 'behavior', 'V1 text with enough length here.')],
        0,
        'c1',
      ),
    );
    let after = applyReviewDecisionsToContext(
      ctx.getMutable().claims,
      ctx.getMutable().hypotheses,
      [
        {
          findingId: 'code-behavior',
          status: 'RevisionRequested',
          reason: 'r1',
        },
      ],
      'evidence-reviewer',
      ctx.contextVersion,
      2,
    );
    ctx.getMutable().claims = after.claims;
    ctx.getMutable().hypotheses = after.hypotheses;

    merger.mergeSync(
      ctx,
      contribution(
        [
          hypo(
            'code-behavior',
            'behavior',
            'V2 text with enough length here.',
            'code-behavior',
          ),
        ],
        ctx.contextVersion,
        'c2',
      ),
    );
    after = applyReviewDecisionsToContext(
      ctx.getMutable().claims,
      ctx.getMutable().hypotheses,
      [
        {
          findingId: 'code-behavior',
          status: 'RevisionRequested',
          reason: 'r2',
        },
      ],
      'evidence-reviewer',
      ctx.contextVersion,
      2,
    );
    ctx.getMutable().claims = after.claims;
    ctx.getMutable().hypotheses = after.hypotheses;

    merger.mergeSync(
      ctx,
      contribution(
        [
          hypo(
            'code-behavior',
            'behavior',
            'V3 text with enough length here.',
            'code-behavior',
          ),
        ],
        ctx.contextVersion,
        'c3',
      ),
    );

    const active = ctx
      .getMutable()
      .hypotheses.filter(
        (e) =>
          e.finding.kind === 'hypothesis' &&
          e.finding.field === 'behavior' &&
          e.status !== 'Superseded' &&
          e.status !== 'Rejected',
      );
    expect(active).toHaveLength(1);
  });
});
