import { describe, expect, it } from 'vitest';

import { resolveLimits } from '../../src/contracts/limits.js';
import { silentAnalysisLogger } from '../../src/logging.js';
import {
  CodeSpecialist,
  ContributionMerger,
  DependencySpecialist,
  DeterministicPlanningStrategy,
  DeterministicSemanticReviewer,
  EvidenceReviewer,
  ImpactSpecialist,
  ReasoningSupervisor,
  SpecialistRegistry,
  adaptContextToInferred,
  createReasoningContext,
  isTrivialHypothesisText,
  publishableEntries,
  type AnalysisSeed,
} from '../../src/index.js';
import type { LanguageModel as LM } from '../../src/specialist/language-model.js';
import { explainFixtureSnapshot } from '../helpers/in-memory-repo.js';

function buildSeed(operation: 'explain' | 'impact' = 'impact'): {
  seed: AnalysisSeed;
  evidenceRegistry: Array<{ id: string; edgeId?: string }>;
  observedFacts: {
    nodeId: string;
    nodeName: string;
    relations: Array<{
      edgeId: string;
      sourceId: string;
      targetId: string;
      type: string;
      evidenceIds: string[];
    }>;
    evidenceIds: string[];
  };
} {
  const snap = explainFixtureSnapshot();
  const node = snap.nodes.find((n) => n.name === 'gamma')!;
  const incident = snap.edges.filter(
    (e) => e.source === node.id || e.target === node.id,
  );
  const relations = incident.map((e) => ({
    edgeId: e.id,
    sourceId: e.source,
    targetId: e.target,
    type: e.type,
    evidenceIds: e.evidence.map((ev) => ev.id),
  }));
  const evidenceIds = [
    ...node.evidence.map((e) => e.id),
    ...relations.flatMap((r) => r.evidenceIds),
    ...relations.map((r) => r.edgeId),
    node.id,
    ...relations.flatMap((r) => [r.sourceId, r.targetId]),
  ];
  const uniqueEvidence = [...new Set(evidenceIds)];
  const authorizedRelations = relations.map((r) => ({
    edgeId: r.edgeId,
    sourceId: r.sourceId,
    targetId: r.targetId,
    type: r.type,
    evidenceIds: r.evidenceIds,
  }));

  return {
    observedFacts: {
      nodeId: node.id,
      nodeName: node.name,
      relations,
      evidenceIds: uniqueEvidence,
    },
    evidenceRegistry: uniqueEvidence.map((id) => ({
      id,
      edgeId: relations.find((r) => r.edgeId === id || r.evidenceIds.includes(id))
        ?.edgeId,
    })),
    seed: {
      operation,
      symbol: 'gamma',
      rationale: null,
      promptPayload: {
        observed: { node: { id: node.id, name: node.name } },
        authorizedRelations,
        untrustedSource: {
          content:
            'export function gamma(x) { if (typeof x === "function") return x; if (x === true) return 1; return Number(x); }',
        },
      },
      authorizedRelations,
      authorizedIds: {
        nodeIds: [
          ...new Set([
            node.id,
            ...relations.flatMap((r) => [r.sourceId, r.targetId]),
          ]),
        ],
        edgeIds: relations.map((r) => r.edgeId),
        evidenceIds: uniqueEvidence,
      },
      nameById: Object.fromEntries(snap.nodes.map((n) => [n.id, n.name])),
      untrustedSource: {
        filePath: 'src/gamma.ts',
        startLine: 1,
        endLine: 5,
        status: 'verified',
        content:
          'export function gamma(x) { if (typeof x === "function") return x; if (x === true) return 1; return Number(x); }',
      },
    },
  };
}

function fakeModel(text: string): LM {
  return {
    async complete() {
      return {
        text,
        model: 'fake',
        latencyMs: 1,
        promptTokens: 10,
        completionTokens: 20,
      };
    },
  };
}

function codePayload(behavior: string): string {
  return JSON.stringify({
    claims: [],
    responsibility: {
      kind: 'hypothesis',
      text: behavior,
      evidenceRefs: ['ev_n_c'],
    },
    participation: null,
    behavior: {
      kind: 'hypothesis',
      text: behavior,
      evidenceRefs: ['ev_n_c'],
    },
    motivation: null,
    consequences: [],
  });
}

function impactPayload(text: string): string {
  return JSON.stringify({
    claims: [],
    responsibility: null,
    participation: null,
    behavior: null,
    motivation: null,
    consequences: [
      {
        kind: 'hypothesis',
        text,
        evidenceRefs: ['e_bc'],
      },
    ],
  });
}

describe('supervisor review barrier', () => {
  it('runs Evidence Reviewer after Impact, not before', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeed('impact');
    const context = createReasoningContext({
      executionId: 'exec-order',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });

    let call = 0;
    const model: LM = {
      async complete({ prompt }) {
        call += 1;
        if (prompt.includes('Impact Specialist') || prompt.includes('consequences')) {
          return {
            text: impactPayload(
              'Componente candidato: beta. Consecuencia: revisar contrato de gamma. Justificación: CALLS. Incertidumbre: sin tests.',
            ),
            model: 'fake',
            latencyMs: 1,
          };
        }
        return {
          text: codePayload(
            'Si x es función la devuelve; si es true retorna 1; en otro caso normaliza con Number(x).',
          ),
          model: 'fake',
          latencyMs: 1,
        };
      },
    };

    const registry = new SpecialistRegistry();
    registry.register(new DependencySpecialist());
    registry.register(new CodeSpecialist(model));
    registry.register(new ImpactSpecialist(model));
    registry.register(new EvidenceReviewer());

    const result = await new ReasoningSupervisor().run({
      operation: 'impact',
      noModel: false,
      context,
      registry,
      limits: resolveLimits(),
      logger: silentAnalysisLogger,
    });

    const order = result.context
      .view()
      .executionState.specialists.filter((s) => s.status === 'completed')
      .map((s) => s.specialistId);

    const impactIdx = order.lastIndexOf('impact');
    const reviewIdx = order.lastIndexOf('evidence-reviewer');
    expect(impactIdx).toBeGreaterThanOrEqual(0);
    expect(reviewIdx).toBeGreaterThan(impactIdx);

    const acceptedImpact = publishableEntries(
      result.context.view().hypotheses,
    ).filter(
      (h) =>
        h.finding.kind === 'hypothesis' && h.finding.field === 'consequence',
    );
    expect(acceptedImpact.length).toBeGreaterThan(0);
    expect(call).toBeGreaterThanOrEqual(2);
  });

  it('re-reviews when new findings appear after a prior review', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeed('explain');
    const context = createReasoningContext({
      executionId: 'exec-rereview',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });

    const registry = new SpecialistRegistry();
    registry.register(new DependencySpecialist());
    registry.register(new CodeSpecialist(null));
    registry.register(new EvidenceReviewer());

    await new ReasoningSupervisor().run({
      operation: 'explain',
      noModel: true,
      context,
      registry,
      limits: resolveLimits(),
      logger: silentAnalysisLogger,
    });

    expect(context.reviewedContextVersion).toBeGreaterThanOrEqual(0);
    const afterFirst = context.reviewedContextVersion;

    const merger = new ContributionMerger();
    const merged = merger.mergeSync(context, {
      contributionId: 'late',
      specialistId: 'code',
      snapshotId: 'snap_explain',
      basedOnVersion: context.contextVersion,
      findings: [
        {
          kind: 'hypothesis',
          id: 'late-hypo',
          field: 'behavior',
          text: 'Cuando x es true retorna 1; si es función la reutiliza; si no, aplica Number(x).',
          evidenceRefs: ['ev_n_c'],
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
    expect(merged.ok).toBe(true);

    await new ReasoningSupervisor().run({
      operation: 'explain',
      noModel: true,
      context,
      registry,
      limits: resolveLimits(),
      logger: silentAnalysisLogger,
    });

    expect(context.reviewedContextVersion).toBeGreaterThan(afterFirst);
    const late = context
      .view()
      .hypotheses.find((h) => h.findingId === 'late-hypo');
    expect(late?.status).toBe('Accepted');
  });
});

describe('shared context immutability and merge', () => {
  it('rejects mutation of shared views including nested maps', () => {
    const { observedFacts, evidenceRegistry } = buildSeed();
    const ctx = createReasoningContext({
      executionId: 'exec-immut',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      budget: resolveLimits(),
    });
    const view = ctx.view();
    expect(() => {
      (view.claims as unknown as unknown[]).push({});
    }).toThrow();
    expect(() => {
      (view.evidenceRegistry as Map<string, unknown>).set('x', { id: 'x' });
    }).toThrow();
    expect(view.reviewedContextVersion).toBe(-1);
  });

  it('rebases compatible parallel contributions from older versions', () => {
    const { observedFacts, evidenceRegistry } = buildSeed();
    const ctx = createReasoningContext({
      executionId: 'exec-rebase',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      budget: resolveLimits(),
    });
    const merger = new ContributionMerger();
    expect(
      merger.mergeSync(ctx, {
        contributionId: 'c1',
        specialistId: 'dependency',
        snapshotId: 'snap_explain',
        basedOnVersion: 0,
        findings: [
          {
            kind: 'relation',
            id: 'f1',
            subjectId: 'n_b',
            predicate: 'CALLS',
            objectId: 'n_c',
            evidenceRefs: ['e_bc'],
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
      }).ok,
    ).toBe(true);

    const rebased = merger.mergeSync(ctx, {
      contributionId: 'c2',
      specialistId: 'code',
      snapshotId: 'snap_explain',
      basedOnVersion: 0,
      findings: [
        {
          kind: 'hypothesis',
          id: 'h1',
          field: 'behavior',
          text: 'Normaliza x con Number cuando no es función ni true.',
          evidenceRefs: ['ev_n_c'],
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
    if (rebased.ok) {
      expect(rebased.rebased).toBe(true);
      expect(rebased.acceptedFindingIds).toEqual(['h1']);
    }
    const stored = ctx.view().contributions.find((c) => c.contributionId === 'c2');
    expect(stored?.originalBasedOnVersion).toBe(0);
    expect(stored?.rebasedFromVersion).toBe(0);
  });

  it('detects real write conflicts when revising a changed finding', () => {
    const { observedFacts, evidenceRegistry } = buildSeed();
    const ctx = createReasoningContext({
      executionId: 'exec-conflict',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      budget: resolveLimits(),
    });
    const merger = new ContributionMerger();
    merger.mergeSync(ctx, {
      contributionId: 'c1',
      specialistId: 'code',
      snapshotId: 'snap_explain',
      basedOnVersion: 0,
      findings: [
        {
          kind: 'hypothesis',
          id: 'h1',
          field: 'behavior',
          text: 'Versión inicial suficientemente descriptiva del flujo.',
          evidenceRefs: ['ev_n_c'],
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
    // Accept it so status changes after basedOnVersion 0.
    const entry = ctx.getMutable().hypotheses[0]!;
    ctx.getMutable().hypotheses[0] = {
      ...entry,
      status: 'Accepted',
      history: [
        ...entry.history,
        { status: 'Accepted', atVersion: 1, reviewerId: 'evidence-reviewer' },
      ],
    };

    const conflict = merger.mergeSync(ctx, {
      contributionId: 'c2',
      specialistId: 'code',
      snapshotId: 'snap_explain',
      basedOnVersion: 0,
      findings: [
        {
          kind: 'hypothesis',
          id: 'h1-rev',
          field: 'behavior',
          text: 'Revisión sobre un hallazgo ya aceptado.',
          evidenceRefs: ['ev_n_c'],
          epistemicStatus: 'hypothesis',
          revisesId: 'h1',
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
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.code).toBe('VERSION_CONFLICT');
  });

  it('blocks rejected findings from reappearing via duplicate merge', () => {
    const { observedFacts, evidenceRegistry } = buildSeed();
    const ctx = createReasoningContext({
      executionId: 'exec-reject-replay',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      budget: resolveLimits(),
    });
    const merger = new ContributionMerger();
    merger.mergeSync(ctx, {
      contributionId: 'c1',
      specialistId: 'code',
      snapshotId: 'snap_explain',
      basedOnVersion: 0,
      findings: [
        {
          kind: 'hypothesis',
          id: 'h1',
          field: 'behavior',
          text: 'returns a function',
          evidenceRefs: ['ev_n_c'],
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
    ctx.getMutable().hypotheses[0] = {
      ...ctx.getMutable().hypotheses[0]!,
      status: 'Rejected',
      history: [
        ...ctx.getMutable().hypotheses[0]!.history,
        { status: 'Rejected', atVersion: 1, reason: 'trivial' },
      ],
    };

    const replay = merger.mergeSync(ctx, {
      contributionId: 'c2',
      specialistId: 'code',
      snapshotId: 'snap_explain',
      basedOnVersion: ctx.contextVersion,
      findings: [
        {
          kind: 'hypothesis',
          id: 'h1-again',
          field: 'behavior',
          text: 'returns a function',
          evidenceRefs: ['ev_n_c'],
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
    expect(replay.ok).toBe(false);
    if (!replay.ok) expect(replay.code).toBe('REJECTED_REPLAY');
  });
});

describe('evidence reviewer quality', () => {
  it('requests revision for hypotheses without evidence', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeed('explain');
    const ctx = createReasoningContext({
      executionId: 'exec-noev',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
    ctx.getMutable().hypotheses.push({
      findingId: 'bare',
      finding: {
        kind: 'hypothesis',
        id: 'bare',
        field: 'behavior',
        text: 'Describe un flujo concreto con ramas y retornos visibles.',
        evidenceRefs: [],
        epistemicStatus: 'hypothesis',
      },
      status: 'Proposed',
      specialistId: 'code',
      contributionId: 'c',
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
      ctx.view(),
    );
    const decisions = JSON.parse(contribution.execution.message ?? '[]') as Array<{
      findingId: string;
      status: string;
    }>;
    expect(decisions.find((d) => d.findingId === 'bare')?.status).toBe(
      'RevisionRequested',
    );
  });

  it('rejects trivial functional explanations', () => {
    expect(isTrivialHypothesisText('returns a function')).toBe(true);
    expect(isTrivialHypothesisText('processes input values')).toBe(true);
    expect(
      isTrivialHypothesisText(
        'Si val es función la reutiliza; true se interpreta como habilitado; un número se normaliza; una cadena se procesa; proxyaddr.compile interviene al final.',
      ),
    ).toBe(false);

    const reviewer = new DeterministicSemanticReviewer();
    const decision = reviewer.review({
      text: 'returns a function',
      excerpt: 'function compileTrust(val) { return function(){} }',
      peerTexts: [],
    });
    expect(decision.status).toBe('RevisionRequested');
  });

  it('does not publish Proposed findings through the report adapter', () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeed('explain');
    const ctx = createReasoningContext({
      executionId: 'exec-unpub',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
    ctx.getMutable().hypotheses.push({
      findingId: 'pending',
      finding: {
        kind: 'hypothesis',
        id: 'pending',
        field: 'behavior',
        text: 'Hallazgo pendiente con detalle suficiente para no ser trivial.',
        evidenceRefs: ['ev_n_c'],
        epistemicStatus: 'hypothesis',
      },
      status: 'Proposed',
      specialistId: 'code',
      contributionId: 'c',
      history: [{ status: 'Proposed', atVersion: 0 }],
      reviewRounds: 0,
    });

    const adapted = adaptContextToInferred(ctx, {
      rationale: null,
      authorizedIds: {
        nodeIds: new Set(seed.authorizedIds.nodeIds),
        edgeIds: new Set(seed.authorizedIds.edgeIds),
        evidenceIds: new Set(seed.authorizedIds.evidenceIds),
      },
      authorizedRelations: seed.authorizedRelations.map((r) => ({
        ...r,
        type: r.type as never,
      })),
    });
    expect(adapted.inferred).toBeNull();
  });
});

describe('planning degradation and budgets', () => {
  it('skips model specialists under noModel and still reviews dependency', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeed('explain');
    const context = createReasoningContext({
      executionId: 'exec-nomodel',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
    let calls = 0;
    const model = {
      async complete() {
        calls += 1;
        return { text: '{}', model: 'fake', latencyMs: 1 };
      },
    };
    const registry = new SpecialistRegistry();
    registry.register(new DependencySpecialist());
    registry.register(new CodeSpecialist(model));
    registry.register(new EvidenceReviewer());

    await new ReasoningSupervisor().run({
      operation: 'explain',
      noModel: true,
      context,
      registry,
      limits: resolveLimits(),
      logger: silentAnalysisLogger,
    });
    expect(calls).toBe(0);
    expect(publishableEntries(context.view().claims).length).toBeGreaterThan(0);
  });

  it('failed dependency does not satisfy Impact gate', () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeed('impact');
    const context = createReasoningContext({
      executionId: 'exec-fail-gate',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
    context.getMutable().executionState.specialists.push({
      specialistId: 'dependency',
      taskId: 'dep-initial',
      status: 'failed',
      error: 'boom',
      modelCalls: 0,
      estimatedTokens: 0,
      latencyMs: 1,
    });
    const plan = new DeterministicPlanningStrategy().plan({
      operation: 'impact',
      noModel: false,
      context: context.view(),
      availableCapabilities: ['dependency', 'code', 'impact', 'evidence_review'],
      limits: resolveLimits(),
    });
    expect(plan.tasks.some((t) => t.kind === 'analyze_impact')).toBe(false);
  });

  it('stops when model budget is exhausted', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeed('explain');
    const limits = resolveLimits({ maxModelCalls: 0 });
    const context = createReasoningContext({
      executionId: 'exec-budget',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: limits,
    });
    const result = await new ReasoningSupervisor().run({
      operation: 'explain',
      noModel: false,
      context,
      registry: (() => {
        const registry = new SpecialistRegistry();
        registry.register(new DependencySpecialist());
        registry.register(new CodeSpecialist(fakeModel('{}')));
        registry.register(new EvidenceReviewer());
        return registry;
      })(),
      limits,
      logger: silentAnalysisLogger,
    });
    expect(result.finishReason).toBe('budget_exhausted');
  });
});
