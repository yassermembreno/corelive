import { describe, expect, it } from 'vitest';

import { resolveLimits } from '../../src/contracts/limits.js';
import { silentAnalysisLogger } from '../../src/logging.js';
import {
  CodeSpecialist,
  DependencySpecialist,
  EvidenceReviewer,
  ImpactSpecialist,
  ReasoningSupervisor,
  SpecialistRegistry,
  createReasoningContext,
  publishableEntries,
} from '../../src/reasoning/index.js';
import { buildSeedFromFixture } from '../helpers/reasoning-fixture.js';

describe('supervised impact collaboration', () => {
  it('completes dependency, code, impact, and review', async () => {
    const { seed, observedFacts, evidenceRegistry } = buildSeedFromFixture('impact');
    const context = createReasoningContext({
      executionId: 'impact-full',
      snapshotId: 'snap_explain',
      observedFacts,
      evidenceRegistry,
      analysisSeed: { ...seed, operation: 'impact' },
      budget: resolveLimits(),
    });

    const ev = seed.authorizedIds.evidenceIds[0]!;
    const edge = seed.authorizedIds.edgeIds[0]!;
    const behavior =
      'Si la entrada es función la reutiliza; si es booleano o número normaliza la entrada y retorna un evaluador según la rama.';
    const consequence =
      'Revisar beta como candidato consumer: incertidumbre de alcance si cambia la firma pública.';

    const model = {
      async complete(input: { prompt: string }) {
        const text = input.prompt.includes('Impact specialist constraints')
          ? JSON.stringify({
              claims: [],
              responsibility: null,
              participation: null,
              behavior: null,
              motivation: null,
              consequences: [
                {
                  kind: 'hypothesis',
                  text: consequence,
                  evidenceRefs: [edge],
                },
              ],
            })
          : JSON.stringify({
              claims: [],
              responsibility: {
                kind: 'hypothesis',
                text: behavior,
                evidenceRefs: [ev],
              },
              participation: null,
              behavior: {
                kind: 'hypothesis',
                text: behavior,
                evidenceRefs: [ev],
              },
              motivation: null,
              consequences: [],
            });
        return {
          text,
          model: 'fake',
          latencyMs: 1,
          promptTokens: 5,
          completionTokens: 10,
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

    expect(result.finishReason).toBe('complete');
    expect(publishableEntries(context.view().hypotheses).length).toBeGreaterThan(
      0,
    );
    expect(
      context.view().hypotheses.some(
        (h) =>
          h.finding.kind === 'hypothesis' &&
          h.finding.field === 'consequence',
      ),
    ).toBe(true);

    const secondImpactPass = await new ImpactSpecialist(model).execute(
      {
        taskId: 'impact-followup',
        kind: 'analyze_impact',
        requiredCapabilities: ['impact'],
        dependsOn: [],
      },
      context.view(),
    );
    expect(secondImpactPass.execution.status).toBe('ok');
  });
});