import { describe, expect, it } from 'vitest';

import { evaluateCompileTrustGate } from '../../eval/compile-trust-gate.js';

/**
 * T7 — inferred === null must never yield status: passed.
 * Against the baseline formula this test is expected RED.
 */

describe('T7 compile-trust evaluation gate', () => {
  it('does not mark passed when inferred is null (no published explanation)', () => {
    const result = evaluateCompileTrustGate({
      schemaOk: true,
      rubricPass: false,
      trivialPublished: false,
      coverageLimited: false,
      inferredPresent: false,
      textsLength: 0,
      modelUsed: true,
      modelAvailable: true,
    });
    expect(result.status).not.toBe('passed');
    expect(result.exitCode).not.toBe(0);
  });

  it('marks blocked when model is unavailable', () => {
    const result = evaluateCompileTrustGate({
      schemaOk: true,
      rubricPass: false,
      trivialPublished: false,
      coverageLimited: false,
      inferredPresent: false,
      textsLength: 0,
      modelUsed: false,
      modelAvailable: false,
    });
    expect(result.status).toBe('blocked');
    expect(result.exitCode).toBe(2);
  });

  it('marks passed only for complete correct coverage', () => {
    const result = evaluateCompileTrustGate({
      schemaOk: true,
      rubricPass: true,
      trivialPublished: false,
      coverageLimited: false,
      inferredPresent: true,
      textsLength: 4,
      modelUsed: true,
      modelAvailable: true,
    });
    expect(result.status).toBe('passed');
    expect(result.exitCode).toBe(0);
  });

  it('does not treat coverage-limited partial as functional pass', () => {
    const result = evaluateCompileTrustGate({
      schemaOk: true,
      rubricPass: false,
      trivialPublished: false,
      coverageLimited: true,
      inferredPresent: true,
      textsLength: 2,
      modelUsed: true,
      modelAvailable: true,
    });
    // partial may be reported, but never as passed with exit 0
    expect(result.status).not.toBe('passed');
    expect(result.exitCode).not.toBe(0);
  });
});
