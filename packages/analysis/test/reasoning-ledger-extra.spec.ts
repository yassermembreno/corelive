import { describe, expect, it } from 'vitest';

import {
  applyReviewDecision,
  createLedgerEntry,
  markUnderReview,
} from '../src/reasoning/reasoning-ledger.js';

describe('reasoning ledger edge cases', () => {
  const base = createLedgerEntry({
    finding: {
      kind: 'hypothesis',
      id: 'h1',
      field: 'behavior',
      text: 'text',
      evidenceRefs: ['ev1'],
      epistemicStatus: 'hypothesis',
    },
    specialistId: 'code',
    contributionId: 'c1',
    atVersion: 0,
  });

  it('rejects mismatched review targets and self-acceptance', () => {
    const mismatch = applyReviewDecision(base, {
      findingId: 'other',
      nextStatus: 'Accepted',
      reason: 'ok',
      reviewerId: 'evidence-reviewer',
      atVersion: 1,
    });
    expect(mismatch.ok).toBe(false);

    const selfAccept = applyReviewDecision(base, {
      findingId: 'h1',
      nextStatus: 'Accepted',
      reason: 'ok',
      reviewerId: 'code',
      atVersion: 1,
    });
    expect(selfAccept.ok).toBe(false);
  });

  it('rejects review transitions from invalid statuses', () => {
    const accepted = { ...base, status: 'Accepted' as const };
    const invalid = applyReviewDecision(accepted, {
      findingId: 'h1',
      nextStatus: 'RevisionRequested',
      reason: 'nope',
      reviewerId: 'evidence-reviewer',
      atVersion: 2,
    });
    expect(invalid.ok).toBe(false);
  });

  it('rejects findings after max review rounds', () => {
    const tired = {
      ...base,
      reviewRounds: 2,
    };
    const rejected = applyReviewDecision(
      tired,
      {
        findingId: 'h1',
        nextStatus: 'RevisionRequested',
        reason: 'again',
        reviewerId: 'evidence-reviewer',
        atVersion: 3,
      },
      { maxReviewRounds: 2 },
    );
    expect(rejected.ok).toBe(true);
    if (rejected.ok) expect(rejected.entry.status).toBe('Rejected');
  });

  it('marks only proposed or revised entries under review', () => {
    const accepted = { ...base, status: 'Accepted' as const };
    expect(markUnderReview(accepted, 1, 'reviewer')).toBe(accepted);
    const underReview = markUnderReview(base, 1, 'reviewer');
    expect(underReview.status).toBe('UnderReview');
  });
});