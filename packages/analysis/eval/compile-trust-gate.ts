/**
 * Pure gate for compileTrust agentic evaluation.
 * Extracted so unit tests can exercise the status formula without Ollama.
 *
 * Status meanings:
 * - passed: complete correct explanation with evidence (rubric pass)
 * - partial: some valid published claims but incomplete coverage
 * - failed: no useful explanation or incorrect claims
 * - blocked: model unavailable
 *
 * partial and failed never satisfy the functional quality gate (exit ≠ 0).
 */

export type CompileTrustGateInput = {
  schemaOk: boolean;
  rubricPass: boolean;
  trivialPublished: boolean;
  coverageLimited: boolean;
  inferredPresent: boolean;
  textsLength: number;
  modelUsed: boolean;
  modelAvailable: boolean;
};

export type CompileTrustGateResult = {
  status: 'passed' | 'partial' | 'failed' | 'blocked';
  honestPartial: boolean;
  /** Exit code: 0 only for passed; partial/failed → 1; blocked → 2 */
  exitCode: number;
};

export function evaluateCompileTrustGate(
  input: CompileTrustGateInput,
): CompileTrustGateResult {
  if (!input.modelAvailable) {
    return { status: 'blocked', honestPartial: false, exitCode: 2 };
  }

  if (!input.schemaOk || input.trivialPublished || !input.modelUsed) {
    return { status: 'failed', honestPartial: false, exitCode: 1 };
  }

  // Full functional pass requires a published explanation and rubric coverage.
  if (input.rubricPass && input.inferredPresent && input.textsLength > 0) {
    return { status: 'passed', honestPartial: false, exitCode: 0 };
  }

  const honestPartial =
    !input.rubricPass &&
    !input.trivialPublished &&
    (input.coverageLimited ||
      !input.inferredPresent ||
      input.textsLength === 0);

  // Partial: valid published text remains, but coverage is incomplete.
  // Never treat absence of explanation (inferred null / empty texts) as pass.
  if (
    honestPartial &&
    input.inferredPresent &&
    input.textsLength > 0 &&
    input.coverageLimited
  ) {
    return { status: 'partial', honestPartial: true, exitCode: 1 };
  }

  return {
    status: 'failed',
    honestPartial,
    exitCode: 1,
  };
}
