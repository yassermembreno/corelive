import { EdgeType } from '@corelive/domain';
import { describe, expect, it } from 'vitest';

import { applyClaimDerivedNarrative } from '../src/specialist/claim-narrative.js';
import {
  checkClaimFidelity,
  validateClaimsAgainstGraph,
  validateInferred,
  type AuthorizedRelation,
} from '../src/specialist/output-validator.js';

/**
 * Fixture: beta (n_b) -CALLS-> gamma (n_c).
 * Historical defect: model claimed gamma calls beta.
 */
const RELATIONS: AuthorizedRelation[] = [
  {
    edgeId: 'e_bc',
    sourceId: 'n_b',
    targetId: 'n_c',
    type: EdgeType.CALLS,
    evidenceIds: ['ev_e_bc', 'ev_shared'],
  },
  {
    edgeId: 'e_ac_imp',
    sourceId: 'n_a',
    targetId: 'n_c',
    type: EdgeType.IMPORTS,
    evidenceIds: ['ev_e_ac_imp', 'ev_shared'],
  },
  {
    edgeId: 'e_ref',
    sourceId: 'n_alone',
    targetId: 'n_c',
    type: EdgeType.REFERENCES,
    evidenceIds: ['ev_e_ref'],
  },
  {
    edgeId: 'e_ac_contains',
    sourceId: 'n_a',
    targetId: 'n_c',
    type: EdgeType.CONTAINS,
    evidenceIds: ['ev_e_ac_contains'],
  },
];

const authorized = {
  nodeIds: new Set(['n_a', 'n_b', 'n_c', 'n_alone']),
  edgeIds: new Set(['e_bc', 'e_ac_imp', 'e_ref', 'e_ac_contains']),
  evidenceIds: new Set([
    'ev_n_c',
    'ev_e_bc',
    'ev_e_ac_imp',
    'ev_e_ref',
    'ev_e_ac_contains',
    'ev_shared',
  ]),
};

describe('semantic fidelity', () => {
  it('rejects inverted CALLS claim (gamma → beta when graph has beta → gamma)', () => {
    const result = validateInferred(
      {
        claims: [
          {
            subjectId: 'n_c',
            predicate: 'CALLS',
            objectId: 'n_b',
            evidenceRefs: ['e_bc'],
          },
        ],
        responsibility: null,
        participation: {
          kind: 'hypothesis',
          text: 'gamma calls beta',
          evidenceRefs: ['ev_e_bc'],
        },
        behavior: null,
        motivation: null,
        consequences: [],
      },
      authorized,
      { rationale: null, authorizedRelations: RELATIONS },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/Inverted relation claim/);
    }
  });

  it('rejects IMPORTS described as CALLS', () => {
    const result = validateInferred(
      {
        claims: [
          {
            subjectId: 'n_a',
            predicate: 'CALLS',
            objectId: 'n_c',
            evidenceRefs: ['e_ac_imp'],
          },
        ],
        responsibility: null,
        participation: null,
        behavior: null,
        motivation: null,
        consequences: [],
      },
      authorized,
      { rationale: null, authorizedRelations: RELATIONS },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/type mismatch|Unsupported|does not match/i);
    }
  });

  it('rejects hypothesis without evidence', () => {
    const result = validateInferred(
      {
        claims: [],
        responsibility: {
          kind: 'hypothesis',
          text: 'does something',
          evidenceRefs: [],
        },
        participation: null,
        behavior: null,
        motivation: null,
        consequences: [],
      },
      authorized,
      { rationale: null, authorizedRelations: RELATIONS },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/evidenceRefs\.length >= 1/);
    }
  });

  it('rejects claim evidence belonging to a different edge', () => {
    const result = validateInferred(
      {
        claims: [
          {
            subjectId: 'n_b',
            predicate: 'CALLS',
            objectId: 'n_c',
            evidenceRefs: ['ev_e_ac_imp'],
          },
        ],
        responsibility: {
          kind: 'hypothesis',
          text: 'gamma returns a flag',
          evidenceRefs: ['ev_n_c'],
        },
        participation: null,
        behavior: null,
        motivation: null,
        consequences: [],
      },
      authorized,
      { rationale: null, authorizedRelations: RELATIONS },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/does not support relation edge/);
    }
  });

  it('rejects claim A CALLS B backed only by node A evidence', () => {
    const authWithNodeA = {
      ...authorized,
      evidenceIds: new Set([...authorized.evidenceIds, 'ev_n_b']),
    };
    const result = validateInferred(
      {
        claims: [
          {
            subjectId: 'n_b',
            predicate: 'CALLS',
            objectId: 'n_c',
            evidenceRefs: ['ev_n_b'],
          },
        ],
        responsibility: {
          kind: 'hypothesis',
          text: 'beta exists',
          evidenceRefs: ['ev_n_b'],
        },
        participation: null,
        behavior: null,
        motivation: null,
        consequences: [],
      },
      authWithNodeA,
      { rationale: null, authorizedRelations: RELATIONS },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/does not support relation edge/);
    }
  });

  it('rejects claim that uses only node evidence', () => {
    const result = validateInferred(
      {
        claims: [
          {
            subjectId: 'n_b',
            predicate: 'CALLS',
            objectId: 'n_c',
            evidenceRefs: ['ev_n_c'],
          },
        ],
        responsibility: {
          kind: 'hypothesis',
          text: 'gamma returns a flag',
          evidenceRefs: ['ev_n_c'],
        },
        participation: null,
        behavior: null,
        motivation: null,
        consequences: [],
      },
      authorized,
      { rationale: null, authorizedRelations: RELATIONS },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/does not support relation edge/);
    }
  });

  it('rejects claim with empty evidenceRefs', () => {
    const result = validateInferred(
      {
        claims: [
          {
            subjectId: 'n_b',
            predicate: 'CALLS',
            objectId: 'n_c',
            evidenceRefs: [],
          },
        ],
        responsibility: null,
        participation: null,
        behavior: null,
        motivation: null,
        consequences: [],
      },
      authorized,
      { rationale: null, authorizedRelations: RELATIONS },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/requires evidenceRefs/);
    }
    const fidelity = checkClaimFidelity(
      [
        {
          subjectId: 'n_b',
          predicate: 'CALLS',
          objectId: 'n_c',
          evidenceRefs: [],
        },
      ],
      RELATIONS,
    );
    expect(fidelity.ok).toBe(false);
    expect(
      fidelity.failures.some((f) => f.startsWith('missing_evidence:')),
    ).toBe(true);
  });

  it('rejects claim that cites a nodeId as evidenceRef', () => {
    const result = validateInferred(
      {
        claims: [
          {
            subjectId: 'n_b',
            predicate: 'CALLS',
            objectId: 'n_c',
            evidenceRefs: ['n_c'],
          },
        ],
        responsibility: {
          kind: 'hypothesis',
          text: 'gamma returns a flag',
          evidenceRefs: ['ev_n_c'],
        },
        participation: null,
        behavior: null,
        motivation: null,
        consequences: [],
      },
      authorized,
      { rationale: null, authorizedRelations: RELATIONS },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/does not support relation edge/);
    }
  });

  it('accepts claim with edgeId and edge-linked evidenceId only', () => {
    const result = validateInferred(
      {
        claims: [
          {
            subjectId: 'n_b',
            predicate: 'CALLS',
            objectId: 'n_c',
            evidenceRefs: ['e_bc', 'ev_e_bc'],
          },
        ],
        responsibility: {
          kind: 'hypothesis',
          text: 'gamma returns a boolean flag',
          evidenceRefs: ['ev_n_c'],
        },
        participation: null,
        behavior: null,
        motivation: null,
        consequences: [],
      },
      authorized,
      { rationale: null, authorizedRelations: RELATIONS },
    );
    expect(result.ok).toBe(true);
  });

  it('checkClaimFidelity rejects node evidence and foreign edge evidence', () => {
    const nodeEv = checkClaimFidelity(
      [
        {
          subjectId: 'n_b',
          predicate: 'CALLS',
          objectId: 'n_c',
          evidenceRefs: ['ev_n_c'],
        },
      ],
      RELATIONS,
    );
    expect(nodeEv.ok).toBe(false);
    expect(
      nodeEv.failures.some((f) => f.startsWith('unsupported_claim_evidence:')),
    ).toBe(true);

    const foreign = checkClaimFidelity(
      [
        {
          subjectId: 'n_b',
          predicate: 'CALLS',
          objectId: 'n_c',
          evidenceRefs: ['ev_e_ac_imp'],
        },
      ],
      RELATIONS,
    );
    expect(foreign.ok).toBe(false);

    const ok = checkClaimFidelity(
      [
        {
          subjectId: 'n_b',
          predicate: 'CALLS',
          objectId: 'n_c',
          evidenceRefs: ['e_bc', 'ev_e_bc'],
        },
      ],
      RELATIONS,
    );
    expect(ok.ok).toBe(true);
  });

  it('rejects ambiguous evidenceId without a disambiguating claim', () => {
    const result = validateInferred(
      {
        claims: [],
        responsibility: null,
        participation: {
          kind: 'hypothesis',
          text: 'related somehow',
          evidenceRefs: ['ev_shared'],
        },
        behavior: null,
        motivation: null,
        consequences: [],
      },
      authorized,
      { rationale: null, authorizedRelations: RELATIONS },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/ambiguous evidence|disambiguating claim/);
    }
  });

  it('rejects edgeId citation without a matching claim', () => {
    const result = validateInferred(
      {
        claims: [],
        responsibility: null,
        participation: {
          kind: 'hypothesis',
          text: 'mentions a call',
          evidenceRefs: ['e_bc'],
        },
        behavior: null,
        motivation: null,
        consequences: [],
      },
      authorized,
      { rationale: null, authorizedRelations: RELATIONS },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/without a matching claim/);
    }
  });

  it('accepts non-relational narrative without claims when node evidence is valid', () => {
    const result = validateInferred(
      {
        claims: [],
        responsibility: {
          kind: 'hypothesis',
          text: 'gamma appears to return a boolean',
          evidenceRefs: ['ev_n_c'],
        },
        participation: null,
        behavior: null,
        motivation: null,
        consequences: [],
      },
      authorized,
      { rationale: null, authorizedRelations: RELATIONS },
    );
    expect(result.ok).toBe(true);
  });

  it('validateClaimsAgainstGraph is shared by runtime and checkClaimFidelity', () => {
    const claims = [
      {
        subjectId: 'n_b' as const,
        predicate: 'CALLS' as const,
        objectId: 'n_c' as const,
        evidenceRefs: ['ev_n_c'],
      },
    ];
    const shared = validateClaimsAgainstGraph(claims, RELATIONS);
    expect(shared.ok).toBe(false);
    const fidelity = checkClaimFidelity(claims, RELATIONS);
    expect(fidelity.ok).toBe(false);
    if (!shared.ok) {
      expect(fidelity.failures).toEqual(shared.failures.map((f) => f.key));
    }
  });

  it('applyClaimDerivedNarrative replaces inverted LLM participation with claim text', () => {
    const validated = validateInferred(
      {
        claims: [
          {
            subjectId: 'n_b',
            predicate: 'CALLS',
            objectId: 'n_c',
            evidenceRefs: ['e_bc', 'ev_e_bc'],
          },
        ],
        responsibility: {
          kind: 'hypothesis',
          text: 'gamma returns a boolean flag',
          evidenceRefs: ['ev_n_c'],
        },
        participation: {
          kind: 'hypothesis',
          text: 'gamma calls beta',
          evidenceRefs: ['e_bc'],
        },
        behavior: {
          kind: 'hypothesis',
          text: 'gamma invokes beta at runtime',
          evidenceRefs: ['e_bc'],
        },
        motivation: null,
        consequences: [],
      },
      authorized,
      { rationale: null, authorizedRelations: RELATIONS },
    );
    expect(validated.ok).toBe(true);
    if (!validated.ok) {
      return;
    }
    const nameById = new Map([
      ['n_b', 'beta'],
      ['n_c', 'gamma'],
    ]);
    const rewritten = applyClaimDerivedNarrative(validated.value, nameById);
    expect(rewritten.participation?.text).toBe('beta CALLS gamma');
    expect(rewritten.participation?.evidenceRefs).toEqual(['e_bc', 'ev_e_bc']);
    expect(rewritten.behavior).toBeNull();
    expect(rewritten.responsibility?.text).toMatch(/boolean flag/);
    expect(rewritten.claims[0]?.subjectId).toBe('n_b');
  });

  it('applyClaimDerivedNarrative leaves non-relational blocks unchanged', () => {
    const block = {
      claims: [],
      responsibility: {
        kind: 'hypothesis' as const,
        text: 'gamma returns a boolean',
        evidenceRefs: ['ev_n_c'],
      },
      participation: null,
      behavior: {
        kind: 'hypothesis' as const,
        text: 'pure computation',
        evidenceRefs: ['ev_n_c'],
      },
      motivation: null,
      consequences: [],
    };
    const out = applyClaimDerivedNarrative(block, new Map([['n_c', 'gamma']]));
    expect(out).toEqual(block);
  });

  it('accepts faithful claim with aligned hypothesis', () => {
    const result = validateInferred(
      {
        claims: [
          {
            subjectId: 'n_b',
            predicate: 'CALLS',
            objectId: 'n_c',
            evidenceRefs: ['e_bc', 'ev_e_bc'],
          },
        ],
        responsibility: {
          kind: 'hypothesis',
          text: 'gamma returns a boolean flag',
          evidenceRefs: ['ev_n_c'],
        },
        participation: {
          kind: 'hypothesis',
          text: 'beta calls gamma',
          evidenceRefs: ['e_bc'],
        },
        behavior: null,
        motivation: null,
        consequences: [],
      },
      authorized,
      { rationale: null, authorizedRelations: RELATIONS },
    );
    expect(result.ok).toBe(true);
  });

  it('checkClaimFidelity flags inverted claims', () => {
    const check = checkClaimFidelity(
      [
        {
          subjectId: 'n_c',
          predicate: 'CALLS',
          objectId: 'n_b',
          evidenceRefs: ['e_bc'],
        },
      ],
      RELATIONS,
    );
    expect(check.ok).toBe(false);
    expect(check.failures.some((f) => f.startsWith('inverted:'))).toBe(true);
  });
});
