import { describe, expect, it } from 'vitest';

import { EdgeType } from '@corelive/domain';

import {
  buildEvidenceToEdgesIndex,
  claimEvidenceSupportsEdge,
  computeEvidenceCoverage,
  parseModelJson,
  relationsFromObserved,
  sanitizeInferredRaw,
  validateInferred,
} from '../src/specialist/output-validator.js';

const authorized = {
  nodeIds: new Set(['n_b', 'n_c']),
  edgeIds: new Set(['e_bc']),
  evidenceIds: new Set(['ev_e_bc', 'ev_n_c']),
};

const RELATIONS = [
  {
    edgeId: 'e_bc',
    sourceId: 'n_b',
    targetId: 'n_c',
    type: EdgeType.CALLS,
    evidenceIds: ['ev_e_bc'],
  },
];

describe('output validator utilities', () => {
  it('merges duplicate relations when building authorized relations', () => {
    const relations = relationsFromObserved({
      localStructure: [
        {
          edgeId: 'e1',
          sourceId: 'a',
          targetId: 'b',
          type: EdgeType.CALLS,
          evidence: [{ id: 'ev1' }],
        },
      ],
      incidentRelations: [
        {
          edgeId: 'e1',
          sourceId: 'a',
          targetId: 'b',
          type: EdgeType.CALLS,
          evidence: [{ id: 'ev2' }],
        },
        {
          edgeId: 'e2',
          sourceId: 'b',
          targetId: 'c',
          type: EdgeType.IMPORTS,
        },
      ],
    });
    expect(relations).toHaveLength(2);
    expect(relations[0]!.evidenceIds.sort()).toEqual(['ev1', 'ev2']);
  });

  it('parses fenced and raw JSON payloads', () => {
    expect(parseModelJson('```\n{"ok":true}\n```')).toEqual({ ok: true });
    expect(parseModelJson('{"plain":1}')).toEqual({ plain: 1 });
  });

  it('sanitizes raw model payloads before validation', () => {
    const sanitized = sanitizeInferredRaw(
      { responsibility: undefined, claims: undefined },
      { rationale: null },
    ) as Record<string, unknown>;
    expect(sanitized.motivation).toBeNull();
    expect(sanitized.responsibility).toBeNull();
    expect(sanitized.claims).toEqual([]);
    expect(sanitized.consequences).toEqual([]);
    expect(sanitizeInferredRaw(null, { rationale: 'doc' })).toBeNull();
  });

  it('indexes evidence ids to edges for claim support checks', () => {
    const index = buildEvidenceToEdgesIndex(RELATIONS);
    expect(claimEvidenceSupportsEdge('ev_e_bc', 'e_bc', index)).toBe(true);
    expect(claimEvidenceSupportsEdge('ev_n_c', 'e_bc', index)).toBe(false);
    expect(claimEvidenceSupportsEdge('e_bc', 'e_bc', index)).toBe(true);
  });

  it('preserves motivation when rationale is present', () => {
    const withMotivation = validateInferred(
      {
        claims: [],
        responsibility: null,
        participation: null,
        behavior: null,
        motivation: {
          kind: 'hypothesis',
          text: 'Because the module documents input normalization.',
          evidenceRefs: ['ev_n_c'],
        },
        consequences: [],
      },
      authorized,
      { rationale: 'documented', authorizedRelations: RELATIONS },
    );
    expect(withMotivation.ok).toBe(true);
    if (withMotivation.ok) {
      expect(withMotivation.value.motivation?.text).toMatch(/normalization/);
    }
  });

  it('rejects hypotheses that cite edges without matching claims', () => {
    const edgeOnlyHypo = validateInferred(
      {
        claims: [],
        responsibility: null,
        participation: null,
        behavior: {
          kind: 'hypothesis',
          text: 'Behavior tied to an edge without an explicit claim.',
          evidenceRefs: ['e_bc'],
        },
        motivation: null,
        consequences: [],
      },
      authorized,
      { rationale: null, authorizedRelations: RELATIONS },
    );
    expect(edgeOnlyHypo.ok).toBe(false);
  });

  it('rejects inverted and weak claims', () => {
    const inverted = validateInferred(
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
        participation: null,
        behavior: null,
        motivation: null,
        consequences: [],
      },
      authorized,
      { rationale: null, authorizedRelations: RELATIONS },
    );
    expect(inverted.ok).toBe(false);

    const weakEvidence = validateInferred(
      {
        claims: [
          {
            subjectId: 'n_b',
            predicate: 'CALLS',
            objectId: 'n_c',
            evidenceRefs: ['ev_n_c'],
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
    expect(weakEvidence.ok).toBe(false);
  });

  it('computes evidence coverage ratios', () => {
    expect(computeEvidenceCoverage(null)).toEqual({
      hypothesisCount: 0,
      withEvidence: 0,
      ratio: 1,
    });
    const cov = computeEvidenceCoverage({
      claims: [],
      responsibility: {
        kind: 'hypothesis',
        text: 'a',
        evidenceRefs: ['ev1'],
      },
      participation: {
        kind: 'hypothesis',
        text: 'b',
        evidenceRefs: [],
      },
      behavior: null,
      motivation: null,
      consequences: [],
    });
    expect(cov.hypothesisCount).toBe(2);
    expect(cov.withEvidence).toBe(1);
    expect(cov.ratio).toBe(0.5);
  });
});