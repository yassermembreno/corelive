import { describe, expect, it } from 'vitest';

import {
  createLedgerEntry,
  entryLogicalId,
  isActiveLedgerStatus,
  logicalIdFor,
  nextVersionedFindingId,
  parseVersionedFindingId,
} from '../../src/reasoning/reasoning-ledger.js';
import { applyReviewDecisionsToContext } from '../../src/reasoning/specialists/evidence-reviewer.js';

describe('identity helpers', () => {
  it('parses versioned and bare finding ids', () => {
    expect(parseVersionedFindingId('code-behavior#3')).toEqual({
      logicalId: 'code-behavior',
      version: 3,
    });
    expect(parseVersionedFindingId('code-behavior')).toEqual({
      logicalId: 'code-behavior',
      version: 1,
    });
  });

  it('mints sequential version ids', () => {
    expect(nextVersionedFindingId('code-behavior')).toBe('code-behavior#1');
    expect(nextVersionedFindingId('code-behavior', 'code-behavior#1')).toBe(
      'code-behavior#2',
    );
    expect(nextVersionedFindingId('code-behavior', 'code-behavior')).toBe(
      'code-behavior#2',
    );
  });

  it('derives logical ids for hypothesis fields and consequences', () => {
    expect(
      logicalIdFor('code', {
        kind: 'hypothesis',
        id: 'code-behavior#1',
        field: 'behavior',
        text: 't',
        evidenceRefs: [],
        epistemicStatus: 'hypothesis',
      }),
    ).toBe('code-behavior');
    expect(
      logicalIdFor('impact', {
        kind: 'hypothesis',
        id: 'impact-consequence-0#2',
        field: 'consequence',
        text: 't',
        evidenceRefs: [],
        epistemicStatus: 'hypothesis',
      }),
    ).toBe('impact-consequence-0');
    expect(
      logicalIdFor('dependency', {
        kind: 'relation',
        id: 'dep-edge1-rev',
        subjectId: 'a',
        predicate: 'CALLS',
        objectId: 'b',
        evidenceRefs: [],
        epistemicStatus: 'fact',
      }),
    ).toBe('dep-edge1');
  });

  it('resolves entryLogicalId with fallback', () => {
    const withLogical = createLedgerEntry({
      finding: {
        kind: 'hypothesis',
        id: 'code-behavior#1',
        field: 'behavior',
        text: 'texto',
        evidenceRefs: [],
        epistemicStatus: 'hypothesis',
      },
      specialistId: 'code',
      contributionId: 'c',
      atVersion: 0,
    });
    expect(entryLogicalId(withLogical)).toBe('code-behavior');
    expect(
      entryLogicalId({
        ...withLogical,
        logicalId: undefined,
      }),
    ).toBe('code-behavior');
  });

  it('classifies active ledger statuses', () => {
    expect(isActiveLedgerStatus('Proposed')).toBe(true);
    expect(isActiveLedgerStatus('Revised')).toBe(true);
    expect(isActiveLedgerStatus('RevisionRequested')).toBe(true);
    expect(isActiveLedgerStatus('UnderReview')).toBe(true);
    expect(isActiveLedgerStatus('Accepted')).toBe(false);
    expect(isActiveLedgerStatus('Rejected')).toBe(false);
    expect(isActiveLedgerStatus('Superseded')).toBe(false);
  });

  it('skips review decisions on superseded and rejected rows', () => {
    const superseded = createLedgerEntry({
      finding: {
        kind: 'hypothesis',
        id: 'h1',
        field: 'behavior',
        text: 'old',
        evidenceRefs: ['ev'],
        epistemicStatus: 'hypothesis',
      },
      specialistId: 'code',
      contributionId: 'c1',
      atVersion: 0,
    });
    superseded.status = 'Superseded';
    const rejected = createLedgerEntry({
      finding: {
        kind: 'hypothesis',
        id: 'h2',
        field: 'responsibility',
        text: 'bad',
        evidenceRefs: ['ev'],
        epistemicStatus: 'hypothesis',
      },
      specialistId: 'code',
      contributionId: 'c2',
      atVersion: 0,
    });
    rejected.status = 'Rejected';
    const active = createLedgerEntry({
      finding: {
        kind: 'hypothesis',
        id: 'h3',
        field: 'behavior',
        text: 'new',
        evidenceRefs: ['ev'],
        epistemicStatus: 'hypothesis',
      },
      specialistId: 'code',
      contributionId: 'c3',
      atVersion: 1,
      revisionOf: 'h1',
    });

    const applied = applyReviewDecisionsToContext(
      [],
      [superseded, rejected, active],
      [
        { findingId: 'h1', status: 'Accepted', reason: 'nope' },
        { findingId: 'h2', status: 'Accepted', reason: 'nope' },
        { findingId: 'h3', status: 'Accepted', reason: 'ok' },
      ],
      'evidence-reviewer',
      2,
      2,
    );
    expect(applied.hypotheses.find((h) => h.findingId === 'h1')?.status).toBe(
      'Superseded',
    );
    expect(applied.hypotheses.find((h) => h.findingId === 'h2')?.status).toBe(
      'Rejected',
    );
    expect(applied.hypotheses.find((h) => h.findingId === 'h3')?.status).toBe(
      'Accepted',
    );
  });
});
