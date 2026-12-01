import { AnalysisRequestSchema } from './contracts/analysis-request.js';
import type { AnalysisReport } from './contracts/analysis-report.js';
import { resolveLimits } from './contracts/limits.js';
import {
  consoleAnalysisLogger,
  type AnalysisLogger,
} from './logging.js';
import {
  AnalysisOrchestrator,
  type AnalysisDependencies,
  type AnalysisFailure,
  type AnalysisSuccess,
} from './orchestrator/analysis-orchestrator.js';
import type { LanguageModel } from './specialist/language-model.js';
import type { SourceEvidenceResult } from './tools/source-evidence-tool.js';

export type RunAnalysisDependencies = {
  graphRepository: AnalysisDependencies['graphRepository'];
  model?: LanguageModel | null;
  logger?: AnalysisLogger;
  limits?: AnalysisDependencies['limits'];
  /** Explicit checkout root for source evidence; never inferred from identity. */
  repositoryRoot?: string;
  /** Defaults to supervised multi-agent reasoning. */
  reasoning?: AnalysisDependencies['reasoning'];
};

export type RunAnalysisResult =
  | AnalysisSuccess
  | { ok: false; error: AnalysisFailure };

export async function runAnalysis(
  requestInput: unknown,
  dependencies: RunAnalysisDependencies,
): Promise<RunAnalysisResult> {
  const parsed = AnalysisRequestSchema.safeParse(requestInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: 'INVALID_REQUEST',
        message: parsed.error.message,
      },
    };
  }

  const limits = resolveLimits(dependencies.limits);
  const logger = dependencies.logger ?? consoleAnalysisLogger;
  const orchestrator = new AnalysisOrchestrator(
    {
      graphRepository: dependencies.graphRepository,
      model: dependencies.model ?? null,
      logger,
      limits,
      repositoryRoot: dependencies.repositoryRoot,
      reasoning: dependencies.reasoning,
    },
    limits,
    logger,
  );

  return orchestrator.run(parsed.data);
}

export type { AnalysisReport, SourceEvidenceResult };
