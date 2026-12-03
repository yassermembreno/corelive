import { z } from 'zod';

export const AnalysisLimitsSchema = z.object({
  maxDepth: z.number().int().min(0).max(5).default(3),
  maxNodes: z.number().int().min(1).max(500).default(100),
  maxEdges: z.number().int().min(1).max(1000).default(200),
  maxEvidenceItems: z.number().int().min(1).max(200).default(50),
  modelTimeoutMs: z.number().int().min(1000).max(120_000).default(30_000),
  /** Max lines returned by SourceEvidenceTool. */
  maxSourceLines: z.number().int().min(1).max(500).default(80),
  /** Max characters returned by SourceEvidenceTool. */
  maxSourceChars: z.number().int().min(100).max(100_000).default(4000),
  /** Max revision rounds per finding in supervised reasoning. */
  maxReviewRounds: z.number().int().min(0).max(5).default(2),
  /** Global cap on language-model calls per analysis execution. */
  maxModelCalls: z.number().int().min(0).max(50).default(6),
  /** Soft budget for estimated tokens (prompt + completion). */
  maxEstimatedTokens: z.number().int().min(0).max(500_000).default(24_000),
  /** Per-specialist timeout; defaults align with modelTimeoutMs. */
  specialistTimeoutMs: z
    .number()
    .int()
    .min(1000)
    .max(120_000)
    .default(30_000),
  /** Wall-clock timeout for the full supervised execution. */
  executionTimeoutMs: z
    .number()
    .int()
    .min(1000)
    .max(600_000)
    .default(60_000),
});

export type AnalysisLimits = z.infer<typeof AnalysisLimitsSchema>;

function envInt(name: string): number | undefined {
  const raw = process.env[name];
  if (raw == null || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Optional env → limits overlay for real Ollama / CLI runs.
 * Kept out of resolveLimits() so unit tests stay hermetic.
 *
 * CORELIVE_MODEL_TIMEOUT_MS, CORELIVE_SPECIALIST_TIMEOUT_MS,
 * CORELIVE_EXECUTION_TIMEOUT_MS, CORELIVE_MAX_MODEL_CALLS,
 * CORELIVE_MAX_REVIEW_ROUNDS, CORELIVE_MAX_ESTIMATED_TOKENS.
 */
export function limitsFromEnv(): Partial<AnalysisLimits> {
  const fromEnv: Partial<AnalysisLimits> = {};
  const modelTimeoutMs = envInt('CORELIVE_MODEL_TIMEOUT_MS');
  const specialistTimeoutMs = envInt('CORELIVE_SPECIALIST_TIMEOUT_MS');
  const executionTimeoutMs = envInt('CORELIVE_EXECUTION_TIMEOUT_MS');
  const maxModelCalls = envInt('CORELIVE_MAX_MODEL_CALLS');
  const maxReviewRounds = envInt('CORELIVE_MAX_REVIEW_ROUNDS');
  const maxEstimatedTokens = envInt('CORELIVE_MAX_ESTIMATED_TOKENS');
  if (modelTimeoutMs != null) fromEnv.modelTimeoutMs = modelTimeoutMs;
  if (specialistTimeoutMs != null) {
    fromEnv.specialistTimeoutMs = specialistTimeoutMs;
  }
  if (executionTimeoutMs != null) fromEnv.executionTimeoutMs = executionTimeoutMs;
  if (maxModelCalls != null) fromEnv.maxModelCalls = maxModelCalls;
  if (maxReviewRounds != null) fromEnv.maxReviewRounds = maxReviewRounds;
  if (maxEstimatedTokens != null) {
    fromEnv.maxEstimatedTokens = maxEstimatedTokens;
  }
  return fromEnv;
}

export function resolveLimits(
  input?: Partial<AnalysisLimits>,
): AnalysisLimits {
  return AnalysisLimitsSchema.parse(input ?? {});
}
