import type { ExecutionBudget } from './types.js';

export type TokenAccounting = 'measured' | 'estimated';

export type BudgetCommitInput = {
  modelCalls: number;
  estimatedTokens: number;
  tokenAccounting?: TokenAccounting;
};

/**
 * Owns execution accounting for LLM spend. ContributionMerger must not
 * mutate budget counters — merges only integrate findings.
 */
export class ExecutionBudgetTracker {
  private reservedCalls = 0;
  private reservedTokens = 0;
  private usedTokensEstimated = 0;
  private usedTokensMeasured = 0;
  private sawEstimatedTokens = false;

  constructor(private readonly budget: ExecutionBudget) {}

  get modelCallsUsed(): number {
    return this.budget.modelCallsUsed;
  }

  get estimatedTokensUsed(): number {
    return this.budget.estimatedTokensUsed;
  }

  get reservedModelCalls(): number {
    return this.reservedCalls;
  }

  get usedMeasuredTokens(): number {
    return this.usedTokensMeasured;
  }

  get usedEstimatedOnlyTokens(): number {
    return this.usedTokensEstimated;
  }

  get hasEstimatedTokens(): boolean {
    return this.sawEstimatedTokens;
  }

  remainingCalls(): number {
    return Math.max(
      0,
      this.budget.maxModelCalls - this.budget.modelCallsUsed - this.reservedCalls,
    );
  }

  remainingTokens(): number {
    return Math.max(
      0,
      this.budget.maxEstimatedTokens -
        this.budget.estimatedTokensUsed -
        this.reservedTokens,
    );
  }

  canAfford(calls: number, tokens = 0): boolean {
    if (calls < 0 || tokens < 0) return false;
    return (
      this.budget.modelCallsUsed + this.reservedCalls + calls <=
        this.budget.maxModelCalls &&
      this.budget.estimatedTokensUsed + this.reservedTokens + tokens <=
        this.budget.maxEstimatedTokens
    );
  }

  /**
   * Reserve capacity for an upcoming parallel wave. Returns false if the
   * full request cannot be reserved (caller should shrink the wave).
   */
  reserve(calls: number, tokens = 0): boolean {
    if (!this.canAfford(calls, tokens)) {
      return false;
    }
    this.reservedCalls += calls;
    this.reservedTokens += tokens;
    return true;
  }

  /** Release unused reservation after a wave completes. */
  releaseUnused(calls: number, tokens = 0): void {
    this.reservedCalls = Math.max(0, this.reservedCalls - calls);
    this.reservedTokens = Math.max(0, this.reservedTokens - tokens);
  }

  /**
   * Commit actual spend. Converts reserved capacity into used. Rejected
   * merges must still call this — budget is never refunded.
   */
  commit(input: BudgetCommitInput): void {
    const calls = Math.max(0, input.modelCalls);
    const tokens = Math.max(0, input.estimatedTokens);
    const accounting = input.tokenAccounting ?? 'estimated';

    // Consume reservation first (up to committed amount).
    const fromReserveCalls = Math.min(this.reservedCalls, calls);
    this.reservedCalls -= fromReserveCalls;
    const fromReserveTokens = Math.min(this.reservedTokens, tokens);
    this.reservedTokens -= fromReserveTokens;

    this.budget.modelCallsUsed += calls;
    this.budget.estimatedTokensUsed += tokens;

    if (accounting === 'measured') {
      this.usedTokensMeasured += tokens;
    } else {
      this.usedTokensEstimated += tokens;
      if (tokens > 0) {
        this.sawEstimatedTokens = true;
      }
    }
  }

  isExhausted(): boolean {
    return (
      this.budget.modelCallsUsed >= this.budget.maxModelCalls ||
      this.budget.estimatedTokensUsed >= this.budget.maxEstimatedTokens
    );
  }
}

/** Tasks that may invoke an LLM (1 slot each when model is enabled). */
export function isLlmCapableTask(kind: string): boolean {
  return (
    kind === 'analyze_code' ||
    kind === 'analyze_impact' ||
    kind === 'revise_finding'
  );
}
