import { describe, expect, it } from 'vitest';

import {
  ExecutionBudgetTracker,
  isLlmCapableTask,
} from '../src/reasoning/execution-budget-tracker.js';
import type { ExecutionBudget } from '../src/reasoning/types.js';

function budget(partial?: Partial<ExecutionBudget>): ExecutionBudget {
  return {
    maxModelCalls: 4,
    maxEstimatedTokens: 10_000,
    maxReviewRounds: 2,
    modelCallsUsed: 0,
    estimatedTokensUsed: 0,
    ...partial,
  };
}

describe('ExecutionBudgetTracker', () => {
  it('reserves and commits without double-counting', () => {
    const b = budget();
    const t = new ExecutionBudgetTracker(b);
    expect(t.reserve(2)).toBe(true);
    expect(t.reservedModelCalls).toBe(2);
    t.commit({ modelCalls: 1, estimatedTokens: 100, tokenAccounting: 'estimated' });
    expect(b.modelCallsUsed).toBe(1);
    expect(t.reservedModelCalls).toBe(1);
    t.commit({ modelCalls: 1, estimatedTokens: 50 });
    expect(b.modelCallsUsed).toBe(2);
    expect(t.reservedModelCalls).toBe(0);
  });

  it('rejects over-reservation and reports remaining', () => {
    const t = new ExecutionBudgetTracker(budget({ maxModelCalls: 2 }));
    expect(t.reserve(2)).toBe(true);
    expect(t.canAfford(1)).toBe(false);
    expect(t.reserve(1)).toBe(false);
    t.releaseUnused(1);
    expect(t.remainingCalls()).toBe(1);
  });

  it('commit after reject still charges (no refund semantics)', () => {
    const b = budget({ maxModelCalls: 3 });
    const t = new ExecutionBudgetTracker(b);
    t.reserve(1);
    // Simulate MERGE_REJECTED path: still commit the spent call.
    t.commit({ modelCalls: 1, estimatedTokens: 20 });
    expect(b.modelCallsUsed).toBe(1);
    expect(t.isExhausted()).toBe(false);
    t.commit({ modelCalls: 2, estimatedTokens: 0 });
    expect(b.modelCallsUsed).toBe(3);
    expect(t.isExhausted()).toBe(true);
  });

  it('tracks estimated vs measured token accounting', () => {
    const t = new ExecutionBudgetTracker(budget());
    t.commit({
      modelCalls: 1,
      estimatedTokens: 40,
      tokenAccounting: 'estimated',
    });
    expect(t.hasEstimatedTokens).toBe(true);
    t.commit({
      modelCalls: 1,
      estimatedTokens: 10,
      tokenAccounting: 'measured',
    });
    expect(t.usedMeasuredTokens).toBe(10);
    expect(t.usedEstimatedOnlyTokens).toBe(40);
  });

  it('identifies LLM-capable task kinds', () => {
    expect(isLlmCapableTask('analyze_code')).toBe(true);
    expect(isLlmCapableTask('analyze_impact')).toBe(true);
    expect(isLlmCapableTask('revise_finding')).toBe(true);
    expect(isLlmCapableTask('analyze_dependencies')).toBe(false);
    expect(isLlmCapableTask('review_evidence')).toBe(false);
  });
});
