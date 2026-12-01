import { describe, expect, it } from 'vitest';

import { presentReport } from '../src/present/report-presenter.js';
import { runAnalysis } from '../src/run-analysis.js';
import { silentAnalysisLogger } from '../src/logging.js';
import {
  LanguageModelError,
  LanguageModelTimeoutError,
  type LanguageModel,
} from '../src/specialist/language-model.js';
import {
  explainFixtureSnapshot,
  InMemoryGraphRepository,
} from './helpers/in-memory-repo.js';

describe('specialist degradation (legacy)', () => {
  const repo = new InMemoryGraphRepository(explainFixtureSnapshot());

  it('keeps observed/derived when model returns invalid JSON payload', async () => {
    const rejected = '{"responsibility":"I invent inverted claims"}';
    const model: LanguageModel = {
      async complete() {
        return {
          text: rejected,
          model: 'fake',
          latencyMs: 1,
        };
      },
    };

    const result = await runAnalysis(
      { operation: 'explain', symbol: 'gamma', noModel: false },
      {
        graphRepository: repo,
        model,
        logger: silentAnalysisLogger,
        reasoning: 'legacy',
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.inferred).toBeNull();
    expect(
      result.value.derived.explain?.callers.some((c) => c.name === 'beta'),
    ).toBe(true);
    expect(
      result.value.limitations.some((l) => l.code === 'INFERENCE_INVALID'),
    ).toBe(true);

    const text = presentReport(result.value);
    expect(text).toContain('Interpretación del modelo no disponible');
    expect(text).toContain('beta');
    expect(text).not.toContain('I invent inverted claims');
    expect(text).not.toContain(rejected);
  });

  it('keeps facts on timeout', async () => {
    const model: LanguageModel = {
      async complete() {
        throw new LanguageModelTimeoutError();
      },
    };

    const result = await runAnalysis(
      { operation: 'impact', symbol: 'gamma', noModel: false, maxDepth: 3 },
      {
        graphRepository: repo,
        model,
        logger: silentAnalysisLogger,
        reasoning: 'legacy',
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.inferred).toBeNull();
    expect(result.value.derived.impact?.structuralConsumers.length).toBeGreaterThan(
      0,
    );
    expect(
      result.value.limitations.some((l) => l.code === 'INFERENCE_TIMEOUT'),
    ).toBe(true);

    const text = presentReport(result.value);
    expect(text).toContain('Interpretación del modelo no disponible');
    expect(text).not.toContain('Language model timed out');
  });

  it('keeps facts on model error', async () => {
    const model: LanguageModel = {
      async complete() {
        throw new LanguageModelError('Ollama HTTP 500: boom');
      },
    };

    const result = await runAnalysis(
      { operation: 'explain', symbol: 'gamma', noModel: false },
      {
        graphRepository: repo,
        model,
        logger: silentAnalysisLogger,
        reasoning: 'legacy',
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.inferred).toBeNull();
    expect(
      result.value.limitations.some((l) => l.code === 'INFERENCE_ERROR'),
    ).toBe(true);
    expect(result.value.limitations.find((l) => l.code === 'INFERENCE_ERROR')
      ?.message).toContain('Ollama HTTP 500');

    const text = presentReport(result.value);
    expect(text).toContain('Interpretación del modelo no disponible');
    expect(text).not.toContain('Ollama HTTP 500');
  });
});

describe('specialist degradation (supervised)', () => {
  const repo = new InMemoryGraphRepository(explainFixtureSnapshot());

  it('keeps observed/derived and omits invented text when code model is invalid', async () => {
    const rejected = '{"responsibility":"I invent inverted claims"}';
    const model: LanguageModel = {
      async complete() {
        return {
          text: rejected,
          model: 'fake',
          latencyMs: 1,
        };
      },
    };

    const result = await runAnalysis(
      { operation: 'explain', symbol: 'gamma', noModel: false },
      {
        graphRepository: repo,
        model,
        logger: silentAnalysisLogger,
        reasoning: 'supervised',
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(
      result.value.derived.explain?.callers.some((c) => c.name === 'beta'),
    ).toBe(true);
    // Dependency claims may still publish; invented narrative must not.
    const text = presentReport(result.value);
    expect(text).toContain('beta');
    expect(text).not.toContain('I invent inverted claims');
    expect(text).not.toContain(rejected);
    if (result.value.inferred?.responsibility) {
      expect(result.value.inferred.responsibility.text).not.toContain(
        'I invent inverted claims',
      );
    }
  });

  it('keeps structural facts when the model times out', async () => {
    const model: LanguageModel = {
      async complete() {
        throw new LanguageModelTimeoutError();
      },
    };

    const result = await runAnalysis(
      { operation: 'impact', symbol: 'gamma', noModel: false, maxDepth: 3 },
      {
        graphRepository: repo,
        model,
        logger: silentAnalysisLogger,
        reasoning: 'supervised',
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.derived.impact?.structuralConsumers.length).toBeGreaterThan(
      0,
    );
    expect(result.value.observed.node.name).toBe('gamma');
  });
});
