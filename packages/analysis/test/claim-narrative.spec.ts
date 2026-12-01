import { describe, expect, it } from 'vitest';

import { applyClaimDerivedNarrative } from '../src/specialist/claim-narrative.js';

describe('applyClaimDerivedNarrative', () => {
  const names = new Map([
    ['n_b', 'beta'],
    ['n_c', 'gamma'],
  ]);

  it('rewrites participation from validated claims and clears behavior', () => {
    const rewritten = applyClaimDerivedNarrative(
      {
        claims: [
          {
            subjectId: 'n_b',
            predicate: 'CALLS',
            objectId: 'n_c',
            evidenceRefs: ['e_bc', 'ev_e_bc'],
          },
        ],
        responsibility: null,
        participation: {
          kind: 'hypothesis',
          text: 'old participation',
          evidenceRefs: ['ev_e_bc'],
        },
        behavior: {
          kind: 'hypothesis',
          text: 'old behavior',
          evidenceRefs: ['ev_e_bc'],
        },
        motivation: null,
        consequences: [],
      },
      names,
    );

    expect(rewritten.participation?.text).toBe('beta CALLS gamma');
    expect(rewritten.participation?.evidenceRefs.sort()).toEqual([
      'e_bc',
      'ev_e_bc',
    ]);
    expect(rewritten.behavior).toBeNull();
  });

  it('returns the block unchanged when there are no claims', () => {
    const original = {
      claims: [],
      responsibility: null,
      participation: null,
      behavior: {
        kind: 'hypothesis' as const,
        text: 'solo comportamiento',
        evidenceRefs: ['ev1'],
      },
      motivation: null,
      consequences: [],
    };
    expect(applyClaimDerivedNarrative(original, names)).toBe(original);
  });
});