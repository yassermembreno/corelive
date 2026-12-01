import { describe, expect, it, vi } from 'vitest';

import { EdgeType } from '@corelive/domain';

import { resolveLimits } from '../src/contracts/limits.js';
import {
  LanguageModelError,
  LanguageModelTimeoutError,
  type LanguageModel,
} from '../src/specialist/language-model.js';
import { CodeSpecialist } from '../src/reasoning/specialists/code-specialist.js';
import { DependencySpecialist } from '../src/reasoning/specialists/dependency-specialist.js';
import { ImpactSpecialist } from '../src/reasoning/specialists/impact-specialist.js';
import { createReasoningContext } from '../src/reasoning/shared-reasoning-context.js';
import { buildSeedFromFixture } from './helpers/reasoning-fixture.js';

const goodBehavior = {
  kind: 'hypothesis',
  text: 'Si la entrada es función la reutiliza; si es booleana devuelve cero; si es numérica normaliza con Number.',
  evidenceRefs: [] as string[],
};

function modelReturning(text: string | Promise<string>, throws?: Error): LanguageModel {
  return {
    async complete() {
      if (throws) throw throws;
      return {
        text: typeof text === 'string' ? text : await text,
        model: 'fake',
        latencyMs: 1,
        promptTokens: 4,
        completionTokens: 8,
      };
    },
  };
}

describe('specialist branch coverage', () => {
  it('DependencySpecialist filters unknown predicates and supports revise', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture();
    const context = createReasoningContext({
      executionId: 'dep-branches',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: {
        ...seed,
        authorizedRelations: [
          ...seed.authorizedRelations,
          {
            edgeId: 'e_related',
            sourceId: 'n_a',
            targetId: 'n_c',
            type: EdgeType.RELATED_TO,
            evidenceIds: [],
          },
          {
            edgeId: 'e_empty_ev',
            sourceId: 'n_a',
            targetId: 'n_c',
            type: EdgeType.IMPORTS,
            evidenceIds: [],
          },
        ],
      },
      budget: resolveLimits(),
    });

    const dep = new DependencySpecialist();
    expect(
      dep.canHandle(
        {
          taskId: 'wrong',
          kind: 'analyze_code',
          requiredCapabilities: ['code'],
          dependsOn: [],
        },
        context.view(),
      ),
    ).toBe(false);
    expect(
      dep.canHandle(
        {
          taskId: 'r',
          kind: 'revise_finding',
          requiredCapabilities: ['dependency'],
          dependsOn: [],
        },
        context.view(),
      ),
    ).toBe(true);

    const initial = await dep.execute(
      {
        taskId: 'dep-initial',
        kind: 'analyze_dependencies',
        requiredCapabilities: ['dependency'],
        dependsOn: [],
      },
      context.view(),
    );
    expect(initial.findings.length).toBeGreaterThan(0);
    const emptyEv = initial.findings.find(
      (f) => f.provenance?.[0]?.edgeId === 'e_empty_ev',
    );
    expect(emptyEv?.evidenceRefs).toEqual(['e_empty_ev']);
    const first = initial.findings[0]!;

    const revised = await dep.execute(
      {
        taskId: 'dep-revise',
        kind: 'revise_finding',
        requiredCapabilities: ['dependency'],
        targetFindingId: first.id,
        feedback: 'fix evidence',
        dependsOn: [],
      },
      context.view(),
    );
    expect(revised.findings).toHaveLength(1);
    expect(revised.findings[0]?.revisesId).toBe(first.id);
  });

  it('CodeSpecialist handles model outcomes', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture();
    const context = createReasoningContext({
      executionId: 'code-branches',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: { ...seed, rationale: 'Documented design intent' },
      budget: resolveLimits(),
    });
    const ev = seed.authorizedIds.evidenceIds[0]!;
    goodBehavior.evidenceRefs = [ev];

    const withoutModel = new CodeSpecialist(null);
    const skipped = await withoutModel.execute(
      {
        taskId: 'code-skip',
        kind: 'analyze_code',
        requiredCapabilities: ['code'],
        dependsOn: [],
      },
      context.view(),
    );
    expect(skipped.execution.status).toBe('skipped');

    const noSeedCtx = createReasoningContext({
      executionId: 'code-noseed',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      budget: resolveLimits(),
    });
    const missingSeed = await new CodeSpecialist(modelReturning('{}')).execute(
      {
        taskId: 'code-noseed',
        kind: 'analyze_code',
        requiredCapabilities: ['code'],
        dependsOn: [],
      },
      noSeedCtx.view(),
    );
    expect(missingSeed.execution.status).toBe('error');

    const invalidJson = await new CodeSpecialist(modelReturning('not json')).execute(
      {
        taskId: 'code-invalid',
        kind: 'analyze_code',
        requiredCapabilities: ['code'],
        dependsOn: [],
      },
      context.view(),
    );
    expect(invalidJson.execution.status).toBe('invalid');

    const timeout = await new CodeSpecialist(
      modelReturning('', new LanguageModelTimeoutError()),
    ).execute(
      {
        taskId: 'code-timeout',
        kind: 'analyze_code',
        requiredCapabilities: ['code'],
        dependsOn: [],
      },
      context.view(),
    );
    expect(timeout.execution.status).toBe('timeout');

    const generic = await new CodeSpecialist({
      async complete() {
        throw 'plain string failure';
      },
    }).execute(
      {
        taskId: 'code-generic',
        kind: 'analyze_code',
        requiredCapabilities: ['code'],
        dependsOn: [],
      },
      context.view(),
    );
    expect(generic.execution.status).toBe('error');

    const lmError = await new CodeSpecialist(
      modelReturning('', new LanguageModelError('boom')),
    ).execute(
      {
        taskId: 'code-error',
        kind: 'analyze_code',
        requiredCapabilities: ['code'],
        dependsOn: [],
      },
      context.view(),
    );
    expect(lmError.execution.status).toBe('error');

    const okPayload = JSON.stringify({
      claims: [],
      responsibility: goodBehavior,
      participation: goodBehavior,
      behavior: goodBehavior,
      motivation: {
        kind: 'hypothesis',
        text: 'Motivación alineada con la justificación documental del símbolo.',
        evidenceRefs: [ev],
      },
      consequences: [],
    });
    const ok = await new CodeSpecialist(modelReturning(okPayload)).execute(
      {
        taskId: 'code-ok',
        kind: 'analyze_code',
        requiredCapabilities: ['code'],
        dependsOn: [],
      },
      context.view(),
    );
    expect(ok.findings.length).toBeGreaterThan(3);
    expect(
      ok.findings.some(
        (f) => f.kind === 'hypothesis' && f.field === 'motivation',
      ),
    ).toBe(true);
    expect(
      ok.findings.some(
        (f) => f.kind === 'hypothesis' && f.field === 'participation',
      ),
    ).toBe(true);
    expect(ok.execution.status).toBe('ok');

    const trivialOnly = JSON.stringify({
      claims: [],
      responsibility: { kind: 'hypothesis', text: 'returns a function', evidenceRefs: [ev] },
      participation: null,
      behavior: null,
      motivation: null,
      consequences: [],
    });
    const trivialProposed = await new CodeSpecialist(
      modelReturning(trivialOnly),
    ).execute(
      {
        taskId: 'code-trivial',
        kind: 'analyze_code',
        requiredCapabilities: ['code'],
        dependsOn: [],
      },
      context.view(),
    );
    // Invalid-but-correctable findings are proposed so the Evidence Reviewer
    // can preserve the rejection reason for a bounded revise round.
    expect(trivialProposed.execution.status).toBe('ok');
    expect(trivialProposed.findings).toHaveLength(1);
    const trivialFinding = trivialProposed.findings[0];
    expect(trivialFinding?.kind).toBe('hypothesis');
    if (trivialFinding?.kind === 'hypothesis') {
      expect(trivialFinding.text).toBe('returns a function');
    }
  });

  it('ImpactSpecialist gates canHandle and parses consequences', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture('impact');
    const context = createReasoningContext({
      executionId: 'impact-branches',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });

    const impact = new ImpactSpecialist(null);
    const gatesOnlyClaims = createReasoningContext({
      executionId: 'impact-gates',
      snapshotId: 'snap',
      observedFacts,
      evidenceRegistry,
      analysisSeed: seed,
      budget: resolveLimits(),
    });
    gatesOnlyClaims.getMutable().claims.push({
      findingId: 'rel-gate',
      finding: {
        kind: 'relation',
        id: 'rel-gate',
        subjectId: 'n_b',
        predicate: 'CALLS',
        objectId: 'n_c',
        evidenceRefs: ['e_bc'],
        epistemicStatus: 'fact',
      },
      status: 'Proposed',
      specialistId: 'dependency',
      contributionId: 'cg',
      history: [{ status: 'Proposed', atVersion: 0 }],
      reviewRounds: 0,
    });
    expect(
      impact.canHandle(
        {
          taskId: 'impact-gate',
          kind: 'analyze_impact',
          requiredCapabilities: ['impact'],
          dependsOn: [],
        },
        gatesOnlyClaims.view(),
      ),
    ).toBe(true);

    expect(
      impact.canHandle(
        {
          taskId: 'not-impact',
          kind: 'analyze_code',
          requiredCapabilities: ['code'],
          dependsOn: [],
        },
        context.view(),
      ),
    ).toBe(false);

    expect(
      impact.canHandle(
        {
          taskId: 'impact',
          kind: 'analyze_impact',
          requiredCapabilities: ['impact'],
          dependsOn: [],
        },
        context.view(),
      ),
    ).toBe(false);

    context.getMutable().executionState.specialists.push({
      specialistId: 'dependency',
      taskId: 'dep-initial',
      status: 'completed',
      modelCalls: 0,
      estimatedTokens: 0,
      latencyMs: 1,
    });

    expect(
      impact.canHandle(
        {
          taskId: 'impact',
          kind: 'analyze_impact',
          requiredCapabilities: ['impact'],
          dependsOn: [],
        },
        context.view(),
      ),
    ).toBe(true);

    const skipped = await impact.execute(
      {
        taskId: 'impact-skip',
        kind: 'analyze_impact',
        requiredCapabilities: ['impact'],
        dependsOn: [],
      },
      context.view(),
    );
    expect(skipped.execution.status).toBe('skipped');

    const edge = seed.authorizedIds.edgeIds[0]!;
    const consequence = {
      kind: 'hypothesis',
      text: 'Revisar beta como candidato consumer: incertidumbre de ejecución real sin traza de runtime.',
      evidenceRefs: [edge],
    };

    const ok = await new ImpactSpecialist(
      modelReturning(
        JSON.stringify({
          claims: [],
          responsibility: null,
          participation: null,
          behavior: null,
          motivation: null,
          consequences: [consequence],
        }),
      ),
    ).execute(
      {
        taskId: 'impact-ok',
        kind: 'analyze_impact',
        requiredCapabilities: ['impact'],
        dependsOn: [],
      },
      context.view(),
    );
    expect(ok.findings.some((f) => f.kind === 'hypothesis')).toBe(true);

    const filtered = await new ImpactSpecialist(
      modelReturning(
        JSON.stringify({
          claims: [],
          responsibility: null,
          participation: null,
          behavior: null,
          motivation: null,
          consequences: [
            { kind: 'hypothesis', text: 'returns a function', evidenceRefs: [edge] },
            { kind: 'hypothesis', text: '', evidenceRefs: [edge] },
            { kind: 'hypothesis', text: 'ok', evidenceRefs: ['missing'] },
          ],
        }),
      ),
    ).execute(
      {
        taskId: 'impact-filter',
        kind: 'analyze_impact',
        requiredCapabilities: ['impact'],
        dependsOn: [],
      },
      context.view(),
    );
    expect(filtered.findings).toHaveLength(0);

    const bad = await new ImpactSpecialist(modelReturning('not-json')).execute(
      {
        taskId: 'impact-bad',
        kind: 'analyze_impact',
        requiredCapabilities: ['impact'],
        dependsOn: [],
      },
      context.view(),
    );
    expect(bad.execution.status).toBe('invalid');

    expect(
      impact.canHandle(
        {
          taskId: 'impact-revise',
          kind: 'revise_finding',
          requiredCapabilities: ['impact'],
          dependsOn: [],
        },
        context.view(),
      ),
    ).toBe(true);
  });
});