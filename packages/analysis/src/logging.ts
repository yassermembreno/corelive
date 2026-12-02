export type AnalysisLogEvent = {
  operation: 'explain' | 'impact';
  model?: string;
  promptVersion?: string;
  latencyMs: number;
  result: 'ok' | 'invalid' | 'timeout' | 'skipped' | 'error';
  nodeCount?: number;
  edgeCount?: number;
  message?: string;
  /** Supervised reasoning correlation (optional). */
  executionId?: string;
  specialistId?: string;
  contextVersion?: number;
  taskId?: string;
  findingId?: string;
  /** Hypothesis field when logging a review decision (debug). */
  field?: string;
  revisionRound?: number;
  reviewRounds?: number;
  reviewStatus?: 'Accepted' | 'RevisionRequested' | 'Rejected';
  /** Machine-readable review/rejection category (debug). */
  reasonCode?:
    | 'INVALID_EVIDENCE'
    | 'SEMANTIC_CONTRADICTION'
    | 'LOW_UTILITY'
    | 'INSUFFICIENT_COVERAGE';
  /** Short review reason — never source excerpts or prompts. */
  reason?: string;
  reviewFeedbackHash?: string;
  modelCalls?: number;
  /** Specialist execution outcome (distinct from merge). */
  specialistResult?: 'ok' | 'invalid' | 'timeout' | 'skipped' | 'error' | 'completed' | 'failed';
  mergeStatus?: 'ok' | 'rejected' | 'conflict' | 'skipped';
  rebaseStatus?: 'none' | 'rebased' | 'attempted';
  finishReason?: string;
};

export type AnalysisLogger = {
  log(event: AnalysisLogEvent): void;
};

/** Default logger: structured fields only — never dumps evidence or prompts. */
export const consoleAnalysisLogger: AnalysisLogger = {
  log(event) {
    console.error(
      JSON.stringify({
        scope: 'corelive.analysis',
        ...event,
      }),
    );
  },
};

export const silentAnalysisLogger: AnalysisLogger = {
  log() {
    // no-op
  },
};
