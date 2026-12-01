import { describe, expect, it } from 'vitest';

import { EdgeType } from '@corelive/domain';

import { silentAnalysisLogger } from '../src/logging.js';
import { ExplanationSpecialist } from '../src/specialist/explanation-specialist.js';
import {
  LanguageModelError,
  LanguageModelTimeoutError,
  type LanguageModel,
} from '../src/specialist/language-model.js';

const RELATIONS = [
  {
    edgeId: 'e_bc',
    sourceId: 'n_b',
    targetId: 'n_c',
    type: EdgeType.CALLS,
    evidenceIds: ['ev_e_bc'],
  },
];

const authorizedIds = {
  nodeIds: new Set(['n_b', 'n_c']),
  edgeIds: new Set(['e_bc']),
  evidenceIds: new Set(['ev_e_bc', 'ev_n_c']),
};

const baseInput = {
  promptPayload: { observed: { node: { id: 'n_c', name: 'gamma' } } },
  authorizedIds,
  authorizedRelations: RELATIONS,
  nameById: new Map([
    ['n_b', 'beta'],
    ['n_c', 'gamma'],
  ]),
  rationale: null as string | null,
  timeoutMs: 5_000,
};

const validPayload = JSON.stringify({
  claims: [],
  responsibility: {
    kind: 'hypothesis',
    text: 'Coordina la normalización de entradas heterogéneas antes de delegar.',
    evidenceRefs: ['ev_n_c'],
  },
  participation: null,
  behavior: null,
  motivation: null,
  consequences: [],
});

describe('ExplanationSpecialist', () => {
  it('skips when no model is configured', async () => {
    const specialist = new ExplanationSpecialist(null, silentAnalysisLogger);
    const result = await specialist.interpret({
      ...baseInput,
      operation: 'explain',
    });
    expect(result.result).toBe('skipped');
    expect(result.inferred).toBeNull();
  });

  it('returns validated inferred for explain and impact', async () => {
    const model: LanguageModel = {
      async complete() {
        return { text: validPayload, model: 'fake', latencyMs: 1 };
      },
    };
    const specialist = new ExplanationSpecialist(model, silentAnalysisLogger);

    const explain = await specialist.interpret({
      ...baseInput,
      operation: 'explain',
    });
    expect(explain.result).toBe('ok');
    expect(explain.inferred?.responsibility?.text).toMatch(/normalización/);

    const impact = await specialist.interpret({
      ...baseInput,
      operation: 'impact',
    });
    expect(impact.result).toBe('ok');
  });

  it('retries once on invalid output then settles with limitation', async () => {
    let calls = 0;
    const model: LanguageModel = {
      async complete() {
        calls += 1;
        return {
          text: '{"claims":[{"subjectId":"n_c","predicate":"CALLS","objectId":"n_b","evidenceRefs":["e_bc"]}]}',
          model: 'fake',
          latencyMs: 1,
        };
      },
    };
    const specialist = new ExplanationSpecialist(model, silentAnalysisLogger);
    const result = await specialist.interpret({
      ...baseInput,
      operation: 'explain',
    });
    expect(calls).toBe(2);
    expect(result.result).toBe('invalid');
    expect(result.limitation?.code).toBe('INFERENCE_INVALID');
  });

  it('maps timeout and model errors', async () => {
    const timeoutModel: LanguageModel = {
      async complete() {
        throw new LanguageModelTimeoutError();
      },
    };
    const timeout = await new ExplanationSpecialist(
      timeoutModel,
      silentAnalysisLogger,
    ).interpret({ ...baseInput, operation: 'impact' });
    expect(timeout.result).toBe('timeout');
    expect(timeout.limitation?.code).toBe('INFERENCE_TIMEOUT');

    const errorModel: LanguageModel = {
      async complete() {
        throw new LanguageModelError('bad gateway');
      },
    };
    const err = await new ExplanationSpecialist(
      errorModel,
      silentAnalysisLogger,
    ).interpret({ ...baseInput, operation: 'explain' });
    expect(err.result).toBe('error');
    expect(err.limitation?.code).toBe('INFERENCE_ERROR');

    const weirdModel: LanguageModel = {
      async complete() {
        throw 'not-an-error';
      },
    };
    const weird = await new ExplanationSpecialist(
      weirdModel,
      silentAnalysisLogger,
    ).interpret({ ...baseInput, operation: 'explain' });
    expect(weird.result).toBe('error');
  });
});