import { describe, expect, it, vi } from 'vitest';

import { EdgeType } from '@corelive/domain';

import { resolveLimits } from '../src/contracts/limits.js';
import {
  EvidenceReviewer,
  applyReviewDecisionsToContext,
  parseReviewDecisions,
} from '../src/reasoning/specialists/evidence-reviewer.js';
import { createReasoningContext } from '../src/reasoning/shared-reasoning-context.js';
import type { AgentContribution } from '../src/reasoning/types.js';
import { buildSeedFromFixture } from './helpers/reasoning-fixture.js';

function ctxWithFixture() {
  const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture();
  return {
    seed,
    context: createReasoningContext({
      executionId: 'exec-evidence-branches',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    }),
  };
}

describe('EvidenceReviewer branch coverage', () => {
  it('rejects provenance evidence missing from registry', async () => {
    const { seed, context } = (() => {
      const fx = buildSeedFromFixture();
      const ctx = createReasoningContext({
        executionId: 'exec-prov-ev',
        snapshotId: 'snap',
        observedFacts: fx.observedFacts,
        evidenceRegistry: fx.evidenceRegistry,
        analysisSeed: fx.seed,
        budget: resolveLimits(),
      });
      return { seed: fx.seed, context: ctx };
    })();
    const rel = seed.authorizedRelations.find((r) => r.type === EdgeType.CALLS)!;

    context.getMutable().claims.push({
      findingId: 'bad-ev-prov',
      finding: {
        kind: 'relation',
        id: 'bad-ev-prov',
        subjectId: rel.sourceId,
        predicate: 'CALLS',
        objectId: rel.targetId,
        evidenceRefs: [rel.edgeId],
        provenance: [{ edgeId: rel.edgeId, evidenceId: 'ev_missing_registry' }],
        epistemicStatus: 'fact',
      },
      status: 'Proposed',
      specialistId: 'dependency',
      contributionId: 'c-ev',
      history: [{ status: 'Proposed', atVersion: 0 }],
      reviewRounds: 0,
    });

    const contribution = await new EvidenceReviewer().execute(
      {
        taskId: 'review-ev-prov',
        kind: 'review_evidence',
        requiredCapabilities: ['evidence_review'],
        dependsOn: [],
      },
      context.view(),
    );
    expect(parseReviewDecisions(contribution)[0]?.status).toBe('Rejected');
  });

  it('rejects provenance when predicate does not match edge type', async () => {
    const { seed, context } = (() => {
      const fx = buildSeedFromFixture();
      const ctx = createReasoningContext({
        executionId: 'exec-predicate',
        snapshotId: 'snap',
        observedFacts: fx.observedFacts,
        evidenceRegistry: fx.evidenceRegistry,
        analysisSeed: fx.seed,
        budget: resolveLimits(),
      });
      return { seed: fx.seed, context: ctx };
    })();
    const rel = seed.authorizedRelations.find((r) => r.type === 'CALLS')!;

    context.getMutable().claims.push({
      findingId: 'wrong-predicate',
      finding: {
        kind: 'relation',
        id: 'wrong-predicate',
        subjectId: rel.sourceId,
        predicate: 'IMPORTS',
        objectId: rel.targetId,
        evidenceRefs: [rel.edgeId],
        provenance: [{ edgeId: rel.edgeId, evidenceId: rel.evidenceIds[0] }],
        epistemicStatus: 'fact',
      },
      status: 'Proposed',
      specialistId: 'dependency',
      contributionId: 'c-pred',
      history: [{ status: 'Proposed', atVersion: 0 }],
      reviewRounds: 0,
    });

    const contribution = await new EvidenceReviewer().execute(
      {
        taskId: 'review-predicate',
        kind: 'review_evidence',
        requiredCapabilities: ['evidence_review'],
        dependsOn: [],
      },
      context.view(),
    );
    const decision = parseReviewDecisions(contribution).find(
      (d) => d.findingId === 'wrong-predicate',
    );
    expect(decision?.status).toBe('Rejected');
  });

  it('rejects non-fixable inverted relation claims', async () => {
    const { seed, context } = (() => {
      const fx = buildSeedFromFixture();
      const ctx = createReasoningContext({
        executionId: 'exec-inverted',
        snapshotId: 'snap',
        observedFacts: fx.observedFacts,
        evidenceRegistry: fx.evidenceRegistry,
        analysisSeed: fx.seed,
        budget: resolveLimits(),
      });
      return { seed: fx.seed, context: ctx };
    })();
    const rel = seed.authorizedRelations.find((r) => r.type === EdgeType.CALLS)!;

    context.getMutable().claims.push({
      findingId: 'inverted',
      finding: {
        kind: 'relation',
        id: 'inverted',
        subjectId: rel.targetId,
        predicate: 'CALLS',
        objectId: rel.sourceId,
        evidenceRefs: [rel.edgeId, ...rel.evidenceIds],
        epistemicStatus: 'fact',
      },
      status: 'Proposed',
      specialistId: 'dependency',
      contributionId: 'c-inv',
      history: [{ status: 'Proposed', atVersion: 0 }],
      reviewRounds: 0,
    });

    const contribution = await new EvidenceReviewer().execute(
      {
        taskId: 'review-inverted',
        kind: 'review_evidence',
        requiredCapabilities: ['evidence_review'],
        dependsOn: [],
      },
      context.view(),
    );
    const decision = parseReviewDecisions(contribution).find(
      (d) => d.findingId === 'inverted',
    );
    expect(decision?.status).toBe('Rejected');
  });

  it('accepts valid relation claims and rejects bad provenance', async () => {
    const { seed, context } = ctxWithFixture();
    const rel = seed.authorizedRelations.find((r) => r.type === EdgeType.CALLS)!;

    context.getMutable().claims.push({
      findingId: 'good-rel',
      finding: {
        kind: 'relation',
        id: 'good-rel',
        subjectId: rel.sourceId,
        predicate: 'CALLS',
        objectId: rel.targetId,
        evidenceRefs: [rel.edgeId, ...rel.evidenceIds],
        provenance: [{ edgeId: rel.edgeId, evidenceId: rel.evidenceIds[0] }],
        epistemicStatus: 'fact',
      },
      status: 'Proposed',
      specialistId: 'dependency',
      contributionId: 'c1',
      history: [{ status: 'Proposed', atVersion: 0 }],
      reviewRounds: 0,
    });

    context.getMutable().claims.push({
      findingId: 'bad-prov',
      finding: {
        kind: 'relation',
        id: 'bad-prov',
        subjectId: rel.sourceId,
        predicate: 'CALLS',
        objectId: rel.targetId,
        evidenceRefs: [rel.edgeId],
        provenance: [{ edgeId: 'e_missing', evidenceId: rel.evidenceIds[0] }],
        epistemicStatus: 'fact',
      },
      status: 'Proposed',
      specialistId: 'dependency',
      contributionId: 'c2',
      history: [{ status: 'Proposed', atVersion: 0 }],
      reviewRounds: 0,
    });

    const contribution = await new EvidenceReviewer().execute(
      {
        taskId: 'review',
        kind: 'review_evidence',
        requiredCapabilities: ['evidence_review'],
        dependsOn: [],
      },
      context.view(),
    );

    const decisions = parseReviewDecisions(contribution);
    expect(decisions.find((d) => d.findingId === 'good-rel')?.status).toBe(
      'Accepted',
    );
    expect(decisions.find((d) => d.findingId === 'bad-prov')?.status).toBe(
      'Rejected',
    );
    expect(
      contribution.limitations.some(
        (l) =>
          l.code === 'INVALID_EVIDENCE' || l.code === 'EVIDENCE_REJECTED',
      ),
    ).toBe(true);
  });

  it('covers hypothesis rejection and revision paths', async () => {
    const { seed, context } = ctxWithFixture();
    const ev = seed.authorizedIds.evidenceIds[0]!;

    context.getMutable().hypotheses.push(
      {
        findingId: 'empty',
        finding: {
          kind: 'hypothesis',
          id: 'empty',
          field: 'behavior',
          text: '   ',
          evidenceRefs: [ev],
          epistemicStatus: 'hypothesis',
        },
        status: 'Proposed',
        specialistId: 'code',
        contributionId: 'h1',
        history: [{ status: 'Proposed', atVersion: 0 }],
        reviewRounds: 0,
      },
      {
        findingId: 'not-hypothesis',
        finding: {
          kind: 'hypothesis',
          id: 'not-hypothesis',
          field: 'behavior',
          text: 'Texto con estado inválido',
          evidenceRefs: [ev],
          epistemicStatus: 'fact' as 'hypothesis',
        },
        status: 'Proposed',
        specialistId: 'code',
        contributionId: 'h2',
        history: [{ status: 'Proposed', atVersion: 0 }],
        reviewRounds: 0,
      },
      {
        findingId: 'no-ev',
        finding: {
          kind: 'hypothesis',
          id: 'no-ev',
          field: 'behavior',
          text: 'Descripción funcional sin referencias asociadas en el grafo.',
          evidenceRefs: [],
          epistemicStatus: 'hypothesis',
        },
        status: 'Proposed',
        specialistId: 'code',
        contributionId: 'h3',
        history: [{ status: 'Proposed', atVersion: 0 }],
        reviewRounds: 0,
      },
      {
        findingId: 'bad-ref',
        finding: {
          kind: 'hypothesis',
          id: 'bad-ref',
          field: 'behavior',
          text: 'Hipótesis con referencia fuera del conjunto autorizado.',
          evidenceRefs: ['ev_unauthorized'],
          epistemicStatus: 'hypothesis',
        },
        status: 'Proposed',
        specialistId: 'code',
        contributionId: 'h4',
        history: [{ status: 'Proposed', atVersion: 0 }],
        reviewRounds: 0,
      },
      {
        findingId: 'motivation-null',
        finding: {
          kind: 'hypothesis',
          id: 'motivation-null',
          field: 'motivation',
          text: 'Motivación inventada sin rationale observado.',
          evidenceRefs: [ev],
          epistemicStatus: 'hypothesis',
        },
        status: 'Proposed',
        specialistId: 'code',
        contributionId: 'h5',
        history: [{ status: 'Proposed', atVersion: 0 }],
        reviewRounds: 0,
      },
    );

    const contribution = await new EvidenceReviewer().execute(
      {
        taskId: 'review-hyp',
        kind: 'review_evidence',
        requiredCapabilities: ['evidence_review'],
        dependsOn: [],
      },
      context.view(),
    );

    const decisions = parseReviewDecisions(contribution);
    expect(decisions.find((d) => d.findingId === 'empty')?.status).toBe('Rejected');
    expect(decisions.find((d) => d.findingId === 'not-hypothesis')?.status).toBe(
      'Rejected',
    );
    expect(decisions.find((d) => d.findingId === 'no-ev')?.status).toBe(
      'RevisionRequested',
    );
    expect(decisions.find((d) => d.findingId === 'bad-ref')?.status).toBe('Rejected');
    expect(decisions.find((d) => d.findingId === 'motivation-null')?.status).toBe(
      'Rejected',
    );
    expect(contribution.openQuestions.length).toBeGreaterThan(0);
  });

  it('ignores unknown finding ids when applying review decisions', () => {
    const { context } = (() => {
      const fx = buildSeedFromFixture();
      return {
        context: createReasoningContext({
          executionId: 'exec-apply-skip',
          snapshotId: 'snap',
          observedFacts: fx.observedFacts,
          evidenceRegistry: fx.evidenceRegistry,
          analysisSeed: fx.seed,
          budget: resolveLimits(),
        }),
      };
    })();

    const applied = applyReviewDecisionsToContext(
      [...context.view().claims],
      [...context.view().hypotheses],
      [
        {
          findingId: 'missing-id',
          status: 'Accepted',
          reason: 'ignored',
        },
      ],
      'evidence-reviewer',
      1,
      resolveLimits().maxReviewRounds,
    );
    expect(applied.claims).toHaveLength(0);
  });

  it('parses review decisions defensively', () => {
    expect(parseReviewDecisions({ execution: {} } as AgentContribution)).toEqual([]);
    expect(
      parseReviewDecisions({
        execution: { message: 'not-json' },
      } as AgentContribution),
    ).toEqual([]);
    expect(
      parseReviewDecisions({
        execution: { message: JSON.stringify([{ findingId: 'x' }]) },
      } as AgentContribution),
    ).toEqual([]);
    expect(
      parseReviewDecisions({
        execution: {
          message: JSON.stringify([
            {
              findingId: 'f1',
              status: 'Accepted',
              reason: 'ok',
            },
          ]),
        },
      } as AgentContribution),
    ).toHaveLength(1);
  });

  it('flags provenance lines outside trusted excerpt', async () => {
    const { seed, context } = (() => {
      const fx = buildSeedFromFixture();
      const ctx = createReasoningContext({
        executionId: 'exec-prov-range',
        snapshotId: 'snap',
        observedFacts: fx.observedFacts,
        evidenceRegistry: fx.evidenceRegistry,
        analysisSeed: fx.seed,
        budget: resolveLimits(),
      });
      return { seed: fx.seed, context: ctx };
    })();

    context.getMutable().hypotheses.push({
      findingId: 'outside-range',
      finding: {
        kind: 'hypothesis',
        id: 'outside-range',
        field: 'behavior',
        text: 'Describe conversiones booleanas y numéricas con ramas explícitas en gamma.',
        evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
        provenance: [{ startLine: 0, endLine: 99 }],
        epistemicStatus: 'hypothesis',
      },
      status: 'Proposed',
      specialistId: 'code',
      contributionId: 'hp',
      history: [{ status: 'Proposed', atVersion: 0 }],
      reviewRounds: 0,
    });

    const contribution = await new EvidenceReviewer().execute(
      {
        taskId: 'review-range',
        kind: 'review_evidence',
        requiredCapabilities: ['evidence_review'],
        dependsOn: [],
      },
      context.view(),
    );
    expect(parseReviewDecisions(contribution)[0]?.status).toBe('RevisionRequested');
  });

  it('rejects confusing import language when no CALLS are authorized', async () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const importsOnly = seed.authorizedRelations.filter(
      (r) => r.type === EdgeType.IMPORTS,
    );
    const context = createReasoningContext({
      executionId: 'exec-import-confusion',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: { ...seed, authorizedRelations: importsOnly },
      budget: resolveLimits(),
    });

    context.getMutable().hypotheses.push({
      findingId: 'import-call',
      finding: {
        kind: 'hypothesis',
        id: 'import-call',
        field: 'participation',
        text: 'El módulo importa y luego llama al símbolo en tiempo de ejecución.',
        evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
        epistemicStatus: 'hypothesis',
      },
      status: 'Proposed',
      specialistId: 'code',
      contributionId: 'h6',
      history: [{ status: 'Proposed', atVersion: 0 }],
      reviewRounds: 0,
    });

    const contribution = await new EvidenceReviewer().execute(
      {
        taskId: 'review-import',
        kind: 'review_evidence',
        requiredCapabilities: ['evidence_review'],
        dependsOn: [],
      },
      context.view(),
    );

    expect(parseReviewDecisions(contribution)[0]?.status).toBe('RevisionRequested');
  });

  it('delegates semantic review to injected reviewer', async () => {
    const { context } = ctxWithFixture();
    const reviewer = new EvidenceReviewer({
      review: vi.fn().mockReturnValue({
        status: 'Rejected',
        reason: 'semantic reject',
      }),
    });

    context.getMutable().hypotheses.push({
      findingId: 'sem',
      finding: {
        kind: 'hypothesis',
        id: 'sem',
        field: 'behavior',
        text: 'Describe entradas booleanas y numéricas con ramas explícitas.',
        evidenceRefs: [context.view().observedFacts.evidenceIds[0]!],
        epistemicStatus: 'hypothesis',
      },
      status: 'Proposed',
      specialistId: 'code',
      contributionId: 'hs',
      history: [{ status: 'Proposed', atVersion: 0 }],
      reviewRounds: 0,
    });

    const contribution = await reviewer.execute(
      {
        taskId: 'review-sem',
        kind: 'review_evidence',
        requiredCapabilities: ['evidence_review'],
        dependsOn: [],
      },
      context.view(),
    );

    expect(parseReviewDecisions(contribution)[0]?.status).toBe('Rejected');
  });
});