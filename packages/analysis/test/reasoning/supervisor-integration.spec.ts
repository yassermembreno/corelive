import { describe, expect, it } from 'vitest';

import { EdgeType } from '@corelive/domain';

import { resolveLimits } from '../../src/contracts/limits.js';
import { silentAnalysisLogger } from '../../src/logging.js';
import {
  CodeSpecialist,
  ContributionMerger,
  DependencySpecialist,
  DeterministicPlanningStrategy,
  EvidenceReviewer,
  ReasoningSupervisor,
  SpecialistRegistry,
  createReasoningContext,
  publishableEntries,
  type AnalysisSeed,
} from '../../src/reasoning/index.js';
import type { LanguageModel } from '../../src/specialist/language-model.js';
import {
  explainFixtureSnapshot,
} from '../helpers/in-memory-repo.js';

function buildSeedFromFixture(): {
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
      operation: 'explain',
      symbol: 'gamma',
      rationale: null,
      promptPayload: {
        observed: { node: { id: node.id, name: node.name } },
        authorizedRelations,
      },
      authorizedRelations,
      authorizedIds: {
        nodeIds: [...new Set([node.id, ...relations.flatMap((r) => [r.sourceId, r.targetId])])],
        edgeIds: relations.map((r) => r.edgeId),
        evidenceIds: uniqueEvidence,
      },
      nameById: Object.fromEntries(snap.nodes.map((n) => [n.id, n.name])),
      untrustedSource: {
        filePath: 'src/gamma.ts',
        startLine: 1,
        endLine: 5,
        status: 'verified',
        content: 'export function gamma(x) { if (x) return x; return 0; }',
      },
    },
  };
}

function registryWith(
  model: LanguageModel | null,
  opts?: { throwingDep?: boolean },
): SpecialistRegistry {
  const registry = new SpecialistRegistry();
  if (opts?.throwingDep) {
    registry.register({
      id: 'dependency',
      capabilities: ['dependency'],
      canHandle: (t) => t.kind === 'analyze_dependencies',
      async execute() {
        throw new Error('dependency boom');
      },
    });
  } else {
    registry.register(new DependencySpecialist());
  }
  registry.register(new CodeSpecialist(model));
  registry.register(new EvidenceReviewer());
  return registry;
}

describe('ReasoningSupervisor integration', () => {
  it('runs explain collaboration: dependency + reviewer accept graph claims', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture();
    const limits = resolveLimits();
    const context = createReasoningContext({
      executionId: 'exec-collab',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: limits,
    });
    const model: LanguageModel = {
      async complete() {
        return {
          text: JSON.stringify({
            claims: [],
            responsibility: {
              kind: 'hypothesis',
              text: 'Normaliza la entrada x devolviendo x cuando es truthy y 0 en caso contrario.',
              evidenceRefs: ['ev_n_c'],
            },
            participation: null,
            behavior: {
              kind: 'hypothesis',
              text: 'Si x es truthy retorna x; en caso contrario retorna 0 según la rama else.',
              evidenceRefs: ['ev_n_c'],
            },
            motivation: null,
            consequences: [],
          }),
          model: 'fake',
          latencyMs: 1,
          promptTokens: 10,
          completionTokens: 20,
        };
      },
    };

    const supervisor = new ReasoningSupervisor();
    const result = await supervisor.run({
      operation: 'explain',
      noModel: false,
      context,
      registry: registryWith(model),
      limits,
      logger: silentAnalysisLogger,
    });

    expect(result.finishReason).toMatch(/complete|no_runnable_tasks/);
    const acceptedClaims = publishableEntries(result.context.view().claims);
    expect(acceptedClaims.length).toBeGreaterThan(0);
    expect(
      acceptedClaims.some(
        (c) =>
          c.finding.kind === 'relation' &&
          c.finding.predicate === 'CALLS' &&
          c.finding.subjectId === 'n_b' &&
          c.finding.objectId === 'n_c',
      ),
    ).toBe(true);

    const acceptedHypos = publishableEntries(result.context.view().hypotheses);
    expect(acceptedHypos.length).toBeGreaterThan(0);
    expect(result.modelCalls).toBeGreaterThanOrEqual(1);
  });

  it('query policy schedules zero specialists / zero model calls', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture();
    const limits = resolveLimits();
    const context = createReasoningContext({
      executionId: 'exec-query',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: limits,
    });
    let modelCalls = 0;
    const model: LanguageModel = {
      async complete() {
        modelCalls += 1;
        return { text: '{}', model: 'fake', latencyMs: 1 };
      },
    };
    const supervisor = new ReasoningSupervisor();
    const result = await supervisor.run({
      operation: 'query',
      noModel: false,
      context,
      registry: registryWith(model),
      limits,
      logger: silentAnalysisLogger,
    });
    expect(result.finishReason).toBe('query_no_specialists');
    expect(result.modelCalls).toBe(0);
    expect(modelCalls).toBe(0);
    expect(result.context.view().contributions).toHaveLength(0);
  });

  it('survives a failing specialist with partial safe result', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture();
    const limits = resolveLimits();
    const context = createReasoningContext({
      executionId: 'exec-fail',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: limits,
    });
    const model: LanguageModel = {
      async complete() {
        return {
          text: JSON.stringify({
            claims: [],
            responsibility: {
              kind: 'hypothesis',
              text: 'ok',
              evidenceRefs: ['ev_n_c'],
            },
            participation: null,
            behavior: null,
            motivation: null,
            consequences: [],
          }),
          model: 'fake',
          latencyMs: 1,
        };
      },
    };
    const supervisor = new ReasoningSupervisor();
    const result = await supervisor.run({
      operation: 'explain',
      noModel: false,
      context,
      registry: registryWith(model, { throwingDep: true }),
      limits,
      logger: silentAnalysisLogger,
    });
    expect(
      result.limitations.some((l) => l.code === 'SPECIALIST_FAILED'),
    ).toBe(true);
    // Code findings may still be accepted after review.
    expect(result.context.view().observedFacts.nodeId).toBe('n_c');
  });

  it('stops when budget is exhausted', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture();
    const limits = resolveLimits({ maxModelCalls: 0 });
    const context = createReasoningContext({
      executionId: 'exec-budget',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: limits,
    });
    let calls = 0;
    const model: LanguageModel = {
      async complete() {
        calls += 1;
        return { text: '{}', model: 'fake', latencyMs: 1 };
      },
    };
    const result = await new ReasoningSupervisor().run({
      operation: 'explain',
      noModel: false,
      context,
      registry: registryWith(model),
      limits,
      logger: silentAnalysisLogger,
    });
    expect(result.finishReason).toBe('budget_exhausted');
    expect(calls).toBe(0);
  });

  it('reviewer requests correction for unsupported claims', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture();
    const limits = resolveLimits();
    const context = createReasoningContext({
      executionId: 'exec-review',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: limits,
    });
    // Inject a bad proposed claim directly via merger.
    const merger = new ContributionMerger();
    merger.mergeSync(context, {
      contributionId: 'bad',
      specialistId: 'dependency',
      snapshotId: 'snap_explain',
      basedOnVersion: 0,
      findings: [
        {
          kind: 'relation',
          id: 'bad-inverted',
          subjectId: 'n_c',
          predicate: 'CALLS',
          objectId: 'n_b',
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
    });
    // Mark dependency as already run so planner goes to review.
    context.getMutable().executionState.specialists.push({
      specialistId: 'dependency',
      taskId: 'dep-initial',
      status: 'completed',
      modelCalls: 0,
      estimatedTokens: 0,
      latencyMs: 1,
    });
    context.getMutable().executionState.specialists.push({
      specialistId: 'code',
      taskId: 'code-initial',
      status: 'completed',
      modelCalls: 0,
      estimatedTokens: 0,
      latencyMs: 1,
    });

    const result = await new ReasoningSupervisor().run({
      operation: 'explain',
      noModel: true,
      context,
      registry: registryWith(null),
      limits,
      logger: silentAnalysisLogger,
    });

    const bad = result.context
      .view()
      .claims.find((c) => c.findingId === 'bad-inverted');
    expect(bad?.status).toBe('Rejected');
    expect(publishableEntries(result.context.view().claims)).toHaveLength(0);
  });

  it('noModel skips code specialist model calls', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture();
    const limits = resolveLimits();
    const context = createReasoningContext({
      executionId: 'exec-nomodel',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: limits,
    });
    let calls = 0;
    const model: LanguageModel = {
      async complete() {
        calls += 1;
        return { text: '{}', model: 'fake', latencyMs: 1 };
      },
    };
    await new ReasoningSupervisor().run({
      operation: 'explain',
      noModel: true,
      context,
      registry: registryWith(model),
      limits,
      logger: silentAnalysisLogger,
    });
    expect(calls).toBe(0);
    expect(
      publishableEntries(context.view().claims).length,
    ).toBeGreaterThan(0);
  });
});

describe('DeterministicPlanningStrategy impact gating', () => {
  it('does not schedule impact before dependency completes', () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture();
    const context = createReasoningContext({
      executionId: 'exec-impact-gate',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: { ...seed, operation: 'impact' },
      budget: resolveLimits(),
    });
    const strategy = new DeterministicPlanningStrategy();
    const plan = strategy.plan({
      operation: 'impact',
      noModel: false,
      context: context.view(),
      availableCapabilities: [
        'dependency',
        'code',
        'impact',
        'evidence_review',
      ],
      limits: resolveLimits(),
    });
    expect(plan.tasks.some((t) => t.kind === 'analyze_impact')).toBe(false);
    expect(plan.tasks.some((t) => t.kind === 'analyze_dependencies')).toBe(
      true,
    );
    void EdgeType;
  });
});
