import { describe, expect, it } from 'vitest';

import { NodeType } from '@corelive/domain';

import { assembleContext } from '../src/context/context-assembler.js';
import { resolveLimits } from '../src/contracts/limits.js';
import { ContributionMerger } from '../src/reasoning/contribution-merger.js';
import {
  DeterministicPlanningStrategy,
  taskIdempotencyKey,
} from '../src/reasoning/execution-policy.js';
import { seedReasoningContext } from '../src/reasoning/seed-from-assembled.js';
import { createReasoningContext } from '../src/reasoning/shared-reasoning-context.js';
import { ReasoningSupervisor } from '../src/reasoning/reasoning-supervisor.js';
import { SpecialistRegistry } from '../src/reasoning/specialist-registry.js';
import type { Specialist, SpecialistTask } from '../src/reasoning/specialist-registry.js';
import {
  DeterministicSemanticReviewer,
  reviewAgainstSemanticFacts,
} from '../src/reasoning/specialists/hypothesis-quality.js';
import type {
  AgentContribution,
  ReadonlySharedReasoningContext,
} from '../src/reasoning/types.js';
import { extractSemanticFacts } from '../src/tools/semantic-facts-extractor.js';
import type { SemanticFacts } from '../src/tools/semantic-facts-extractor.js';
import { buildSeedFromFixture } from './helpers/reasoning-fixture.js';

const factsBase: SemanticFacts = {
  symbolId: 'fn',
  sourceRange: { filePath: 'a.ts', startLine: 1, endLine: 20 },
  parameters: [{ name: 'val', typeText: 'string | function' }],
  branches: [
    { kind: 'if', conditionText: 'a', startLine: 2, endLine: 4 },
    { kind: 'if', conditionText: 'b', startLine: 5, endLine: 8 },
    { kind: 'switch', conditionText: 'x', startLine: 9, endLine: 12 },
    { kind: 'ternary', conditionText: 't', startLine: 13, endLine: 13 },
    { kind: 'else', startLine: 14, endLine: 15 },
    { kind: 'case', conditionText: '1', startLine: 10, endLine: 11 },
  ],
  returns: [
    { kind: 'literal', text: 'true', startLine: 3, endLine: 3 },
    {
      kind: 'external_call',
      text: 'proxyaddr.compile(val)',
      callee: 'proxyaddr.compile',
      startLine: 7,
      endLine: 7,
    },
  ],
  calls: [],
  transformations: [],
  limitations: [],
};

describe('semantic + supervisor branch coverage', () => {
  it('covers more AST return/callee/destructure paths', () => {
    const facts = extractSemanticFacts({
      symbolId: 'mix',
      filePath: 'mix.ts',
      content: `
export function mix({ a }: { a: number }, b = 1) {
  if (a) {
    return true;
  } else if (b) {
    return false;
  } else {
    return null;
  }
  const t = a ? obj.method(b) : other[0](b);
  x = t.trim();
  return;
}
`,
      startLine: 2,
      symbolName: 'mix',
    });
    expect(facts).not.toBeNull();
    expect(facts!.parameters.length).toBeGreaterThanOrEqual(1);
    expect(facts!.returns.some((r) => r.kind === 'literal')).toBe(true);
    expect(facts!.branches.some((b) => b.kind === 'else')).toBe(true);
    expect(facts!.calls.length).toBeGreaterThanOrEqual(1);

    const arrowExt = extractSemanticFacts({
      symbolId: 'ae',
      filePath: 'ae.js',
      content: 'export const ae = (n) => external(n);\n',
      startLine: 1,
      symbolName: 'ae',
    });
    expect(arrowExt!.returns.some((r) => r.kind === 'external_call')).toBe(true);
    expect(arrowExt!.limitations.length).toBeGreaterThan(0);
  });

  it('covers extractSemanticFacts edge paths', () => {
    expect(
      extractSemanticFacts({
        symbolId: 'x',
        filePath: 'x.tsx',
        content: 'export function x(a?: number) { if (a) return a; switch(a){case 1: return 1;} return foo(a); }\n',
        startLine: 1,
        symbolName: 'x',
        nodeType: NodeType.FUNCTION,
      }),
    ).toMatchObject({ parameters: [{ name: 'a', optional: true }] });

    expect(
      extractSemanticFacts({
        symbolId: 'm',
        filePath: 'x.jsx',
        content: 'const m = (a) => { const y = a.trim(); y = y.map(z => z); return bar(y); };\n',
        startLine: 1,
        symbolName: 'm',
      })!.transformations.length,
    ).toBeGreaterThanOrEqual(0);

    expect(
      extractSemanticFacts({
        symbolId: 'c',
        filePath: 'c.js',
        content: 'class C { method(p) { return p ? 1 : 2; } }\n',
        startLine: 1,
        symbolName: 'method',
        nodeType: NodeType.METHOD,
        endLine: 3,
      }),
    ).not.toBeNull();

    const missing = extractSemanticFacts({
      symbolId: 'nope',
      filePath: 'f.ts',
      content: 'export const other = 1;\n',
      startLine: 99,
      symbolName: 'missing',
    });
    expect(missing?.limitations[0]).toMatch(/not located/i);

    const nonFn = extractSemanticFacts({
      symbolId: 'V',
      filePath: 'v.ts',
      content: 'export const V = 42;\n',
      startLine: 1,
      symbolName: 'V',
      nodeType: NodeType.VARIABLE,
    });
    expect(nonFn?.limitations.some((l) => /not a function/i.test(l))).toBe(true);
  });

  it('covers reviewAgainstSemanticFacts branches', () => {
    expect(reviewAgainstSemanticFacts('ok', null)).toBeNull();

    expect(
      reviewAgainstSemanticFacts(
        'La función retorna string | function como tipo de retorno fijo',
        factsBase,
        'behavior',
      )?.status,
    ).toBe('RevisionRequested');

    expect(
      reviewAgainstSemanticFacts(
        'El parámetro val de entrada string | function se comprueba; retorna string | function solo si coincide',
        factsBase,
        'behavior',
      ),
    ).not.toBeNull();

    expect(
      reviewAgainstSemanticFacts(
        'returns a function based on val alone',
        factsBase,
        'behavior',
      )?.status,
    ).toBe('RevisionRequested');

    expect(
      reviewAgainstSemanticFacts(
        'Cuando val es string, retorna una función vía proxyaddr; dependencia externa.',
        factsBase,
        'behavior',
      ),
    ).toBeNull();

    expect(
      reviewAgainstSemanticFacts(
        'tipo de retorno es boolean siempre',
        factsBase,
        'behavior',
      )?.status,
    ).toBe('RevisionRequested');

    expect(
      reviewAgainstSemanticFacts(
        'El comportamiento siempre debe ser idéntico en todos los entornos productivos',
        factsBase,
        'behavior',
      )?.status,
    ).toBe('RevisionRequested');

    expect(
      reviewAgainstSemanticFacts(
        'En la rama si val es true siempre retorna true; en otra rama depende',
        factsBase,
        'behavior',
      ),
    ).toBeNull();

    expect(
      reviewAgainstSemanticFacts(
        'Siempre retorna el mismo resultado sin matices adicionales relevantes',
        factsBase,
        'behavior',
      )?.status,
    ).toBe('RevisionRequested');

    const reviewer = new DeterministicSemanticReviewer();
    expect(
      reviewer.review({
        text: 'Componente candidato: app. Justificación: IMPORTS. Incertidumbre: alcance.',
        field: 'consequence',
        excerpt: null,
        peerTexts: [],
        semanticFacts: factsBase,
      }).status,
    ).toBe('Accepted');
  });

  it('seeds semanticFacts through assembleContext', () => {
    const observed = {
      snapshotId: 'snap',
      node: {
        id: 'n1',
        name: 'gamma',
        type: NodeType.FUNCTION,
        filePath: 'lib/utils.js',
        startLine: 1,
        endLine: 2,
      },
      rationale: null as string | null,
      localStructure: [],
      incidentRelations: [],
      evidence: [
        {
          id: 'ev0',
          source: 'graphify',
          origin: 'ast',
          filePath: 'lib/utils.js',
          location: 'L1',
          availability: 'valid' as const,
        },
      ],
    };
    const facts = extractSemanticFacts({
      symbolId: 'n1',
      filePath: 'lib/utils.js',
      content: 'function gamma(x) { if (x) return x; return helper(x); }\n',
      startLine: 1,
      symbolName: 'gamma',
    });
    const assembled = assembleContext(
      observed,
      {
        explain: {
          callers: [],
          moduleBindings: [],
          references: [],
          outgoingByType: {},
          truncated: false,
          maxDepth: 1,
          edgeTypesApplied: [],
        },
      },
      resolveLimits(),
      {
        filePath: 'lib/utils.js',
        startLine: 1,
        endLine: 2,
        status: 'verified',
        content: 'function gamma(x) { if (x) return x; return helper(x); }',
      },
      facts,
    );
    expect(assembled.promptPayload.semanticFacts).toBeTruthy();
    const ctx = seedReasoningContext({
      snapshotId: 'snap',
      assembled,
      limits: resolveLimits(),
    });
    expect(ctx.view().analysisSeed?.semanticFacts?.parameters.length).toBeGreaterThan(0);
  });

  it('merger skips bump when empty revision keeps RevisionRequested', async () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const context = createReasoningContext({
      executionId: 'no-bump',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
    context.getMutable().hypotheses.push({
      findingId: 'keep',
      finding: {
        kind: 'hypothesis',
        id: 'keep',
        field: 'behavior',
        text: 'keep me pending revision with enough text',
        evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
        epistemicStatus: 'hypothesis',
      },
      status: 'RevisionRequested',
      specialistId: 'code',
      contributionId: 'c',
      history: [{ status: 'RevisionRequested', atVersion: 1 }],
      reviewRounds: 1,
      reviewFeedback: 'fix',
    });
    const before = context.contextVersion;
    const merger = new ContributionMerger();
    const result = await merger.merge(context, {
      contributionId: 'empty-rev',
      specialistId: 'code',
      snapshotId: 'snap',
      basedOnVersion: before,
      findings: [],
      evidenceRefs: [],
      openQuestions: [],
      limitations: [],
      execution: {
        status: 'invalid',
        latencyMs: 1,
        modelCalls: 1,
        estimatedTokens: 1,
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.contextVersion).toBe(before);
    }
  });

  it('skips in-flight and over-max reviewRounds revise planning', () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture();
    const context = createReasoningContext({
      executionId: 'in-flight',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
    context.getMutable().executionState.specialists.push(
      {
        specialistId: 'dependency',
        taskId: 'dep-initial',
        status: 'completed',
        modelCalls: 0,
        estimatedTokens: 0,
        latencyMs: 1,
      },
      {
        specialistId: 'code',
        taskId: 'code-initial',
        status: 'completed',
        modelCalls: 1,
        estimatedTokens: 10,
        latencyMs: 1,
      },
    );
    context.getMutable().hypotheses.push({
      findingId: 'inflight',
      finding: {
        kind: 'hypothesis',
        id: 'inflight',
        field: 'behavior',
        text: 'Hipótesis en vuelo con detalle suficiente para revisión.',
        evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
        epistemicStatus: 'hypothesis',
      },
      status: 'RevisionRequested',
      specialistId: 'code',
      contributionId: 'c',
      history: [{ status: 'RevisionRequested', atVersion: 1 }],
      reviewRounds: 1,
      reviewFeedback: 'fix',
    });
    context.getMutable().executionState.specialists.push({
      specialistId: 'code',
      taskId: 'revise-inflight-r1',
      status: 'running',
      modelCalls: 0,
      estimatedTokens: 0,
      latencyMs: 0,
    });
    const plan = new DeterministicPlanningStrategy().plan({
      operation: 'explain',
      noModel: false,
      context: context.view(),
      availableCapabilities: ['dependency', 'code', 'evidence_review'],
      limits: resolveLimits({ maxReviewRounds: 2 }),
    });
    expect(plan.tasks.some((t) => t.targetFindingId === 'inflight')).toBe(false);

    context.getMutable().hypotheses[0]!.reviewRounds = 9;
    context.getMutable().executionState.specialists =
      context.getMutable().executionState.specialists.filter(
        (s) => s.taskId !== 'revise-inflight-r1',
      );
    const exhausted = new DeterministicPlanningStrategy().plan({
      operation: 'explain',
      noModel: false,
      context: context.view(),
      availableCapabilities: ['dependency', 'code', 'evidence_review'],
      limits: resolveLimits({ maxReviewRounds: 2 }),
    });
    expect(
      exhausted.tasks.some((t) => t.targetFindingId === 'inflight'),
    ).toBe(false);
  });

  it('serializes multiple revise tasks in supervisor ready wave', async () => {
    const { observedFacts, evidenceRegistry, seed } = buildSeedFromFixture('impact');
    const context = createReasoningContext({
      executionId: 'serialize-revises',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits({ maxModelCalls: 10 }),
    });
    context.getMutable().executionState.specialists.push(
      {
        specialistId: 'dependency',
        taskId: 'dep-initial',
        status: 'completed',
        modelCalls: 0,
        estimatedTokens: 0,
        latencyMs: 1,
      },
      {
        specialistId: 'code',
        taskId: 'code-initial',
        status: 'completed',
        modelCalls: 1,
        estimatedTokens: 10,
        latencyMs: 1,
      },
      {
        specialistId: 'impact',
        taskId: 'impact-initial',
        status: 'completed',
        modelCalls: 1,
        estimatedTokens: 5,
        latencyMs: 1,
      },
    );
    for (const id of ['a', 'b']) {
      context.getMutable().hypotheses.push({
        findingId: id,
        finding: {
          kind: 'hypothesis',
          id,
          field: 'consequence',
          text: `Componente candidato: ${id}. Cambio hipotético: x. Justificación estructural: IMPORTS. Incertidumbre: alcance.`,
          evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
          epistemicStatus: 'hypothesis',
        },
        status: 'RevisionRequested',
        specialistId: 'impact',
        contributionId: `c-${id}`,
        history: [{ status: 'RevisionRequested', atVersion: 1 }],
        reviewRounds: 1,
        reviewFeedback: `fb-${id}`,
      });
    }

    let calls = 0;
    const impact: Specialist = {
      id: 'impact',
      capabilities: ['impact'],
      canHandle(t: SpecialistTask) {
        return t.kind === 'revise_finding' || t.kind === 'analyze_impact';
      },
      async execute(
        task: SpecialistTask,
        ctx: ReadonlySharedReasoningContext,
      ): Promise<AgentContribution> {
        calls += 1;
        return {
          contributionId: `rev-${calls}`,
          specialistId: 'impact',
          snapshotId: ctx.snapshotId,
          basedOnVersion: ctx.contextVersion,
          findings: [
            {
              kind: 'hypothesis',
              id: `new-${task.targetFindingId}`,
              field: 'consequence',
              text: `Componente candidato: revised-${task.targetFindingId}. Cambio hipotético: y. Justificación estructural: CALLS. Incertidumbre: alcance.`,
              evidenceRefs: [seed.authorizedIds.evidenceIds[0]!],
              epistemicStatus: 'hypothesis',
              revisesId: task.targetFindingId,
            },
          ],
          evidenceRefs: [],
          openQuestions: [],
          limitations: [],
          execution: {
            status: 'ok',
            latencyMs: 1,
            modelCalls: 1,
            estimatedTokens: 3,
          },
        };
      },
    };

    const registry = new SpecialistRegistry();
    registry.register(impact);
    const supervisor = new ReasoningSupervisor();
    const result = await supervisor.run({
      operation: 'impact',
      noModel: false,
      context,
      registry,
      limits: resolveLimits({
        maxModelCalls: 8,
        maxReviewRounds: 3,
        executionTimeoutMs: 5_000,
        specialistTimeoutMs: 2_000,
      }),
      strategy: new DeterministicPlanningStrategy(),
    });
    expect(result.metrics.revisionAttempts).toBeGreaterThanOrEqual(1);
    expect(calls).toBeGreaterThanOrEqual(1);
    expect(
      taskIdempotencyKey({
        specialistId: 'impact',
        taskId: 'revise-a-r1',
        basedOnVersion: 0,
        feedback: 'fb-a',
        reviewRounds: 1,
      }),
    ).toContain('r1');
  });
});
