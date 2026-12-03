import { afterEach, describe, expect, it } from 'vitest';

import { limitsFromEnv, resolveLimits } from '../src/contracts/limits.js';

describe('limitsFromEnv', () => {
  const original = { ...process.env };

  afterEach(() => {
    process.env = { ...original };
  });

  it('returns empty overlay when env unset', () => {
    delete process.env.CORELIVE_MODEL_TIMEOUT_MS;
    delete process.env.CORELIVE_SPECIALIST_TIMEOUT_MS;
    delete process.env.CORELIVE_EXECUTION_TIMEOUT_MS;
    delete process.env.CORELIVE_MAX_MODEL_CALLS;
    delete process.env.CORELIVE_MAX_REVIEW_ROUNDS;
    delete process.env.CORELIVE_MAX_ESTIMATED_TOKENS;
    expect(limitsFromEnv()).toEqual({});
  });

  it('parses numeric env overrides and ignores garbage', () => {
    process.env.CORELIVE_MODEL_TIMEOUT_MS = '90000';
    process.env.CORELIVE_SPECIALIST_TIMEOUT_MS = '120000';
    process.env.CORELIVE_EXECUTION_TIMEOUT_MS = '400000';
    process.env.CORELIVE_MAX_MODEL_CALLS = '16';
    process.env.CORELIVE_MAX_REVIEW_ROUNDS = '3';
    process.env.CORELIVE_MAX_ESTIMATED_TOKENS = '120000';
    expect(limitsFromEnv()).toEqual({
      modelTimeoutMs: 90_000,
      specialistTimeoutMs: 120_000,
      executionTimeoutMs: 400_000,
      maxModelCalls: 16,
      maxReviewRounds: 3,
      maxEstimatedTokens: 120_000,
    });

    process.env.CORELIVE_MAX_MODEL_CALLS = 'not-a-number';
    expect(limitsFromEnv().maxModelCalls).toBeUndefined();
  });

  it('does not leak into resolveLimits without explicit merge', () => {
    process.env.CORELIVE_MAX_MODEL_CALLS = '40';
    expect(resolveLimits().maxModelCalls).toBe(6);
    expect(resolveLimits(limitsFromEnv()).maxModelCalls).toBe(40);
  });
});
