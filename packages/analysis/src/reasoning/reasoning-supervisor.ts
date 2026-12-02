import type { AnalysisLimits } from '../contracts/limits.js';
import type { AnalysisLogger } from '../logging.js';
import { ContributionMerger } from './contribution-merger.js';
import {
  ExecutionBudgetTracker,
  isLlmCapableTask,
} from './execution-budget-tracker.js';
import {
  DeterministicPlanningStrategy,
  taskIdempotencyKey,
  type PlanningOperation,
  type PlanningStrategy,
} from './execution-policy.js';
import {
  applyReviewDecisionsToContext,
  parseReviewDecisions,
} from './specialists/evidence-reviewer.js';
import type {
  Specialist,
  SpecialistRegistry,
  SpecialistTask,
} from './specialist-registry.js';
import type { SharedReasoningContext } from './shared-reasoning-context.js';
import type {
  AgentContribution,
  SpecialistExecutionRecord,
} from './types.js';

export type SupervisorRunInput = {
  operation: PlanningOperation;
  noModel: boolean;
  context: SharedReasoningContext;
  registry: SpecialistRegistry;
  limits: AnalysisLimits;
  strategy?: PlanningStrategy;
  logger?: AnalysisLogger;
  signal?: AbortSignal;
};

export type SupervisorFinishReason =
  | 'complete'
  | 'no_runnable_tasks'
  | 'budget_exhausted'
  | 'timeout'
  | 'review_rounds_exhausted'
  | 'query_no_specialists'
  | 'pending_review';

export type SupervisorConvergenceMetrics = {
  revisionAttempts: number;
  duplicateRevisionsAvoided: number;
  mergeConflicts: number;
  mergeRejected: number;
  acceptedFindings: number;
  rejectedFindings: number;
  pendingRevisionFindings: number;
  modelCalls: number;
  latencyMs: number;
};

export type SupervisorRunResult = {
  context: SharedReasoningContext;
  finishReason: SupervisorFinishReason;
  modelCalls: number;
  estimatedTokens: number;
  limitations: Array<{ code: string; message: string }>;
  metrics: SupervisorConvergenceMetrics;
};

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => reject(new Error('Specialist timeout')), ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Coordinates specialist execution: DAG parallelism for independent tasks,
 * serialized contribution merges, deterministic replanning.
 */
export class ReasoningSupervisor {
  private readonly merger = new ContributionMerger();
  private readonly defaultStrategy = new DeterministicPlanningStrategy();

  async run(input: SupervisorRunInput): Promise<SupervisorRunResult> {
    const {
      operation,
      noModel,
      context,
      registry,
      limits,
      logger,
      signal,
    } = input;
    const strategy = input.strategy ?? this.defaultStrategy;
    const limitations: Array<{ code: string; message: string }> = [];
    const started = Date.now();
    const metrics: SupervisorConvergenceMetrics = {
      revisionAttempts: 0,
      duplicateRevisionsAvoided: 0,
      mergeConflicts: 0,
      mergeRejected: 0,
      acceptedFindings: 0,
      rejectedFindings: 0,
      pendingRevisionFindings: 0,
      modelCalls: 0,
      latencyMs: 0,
    };
    const tracker = new ExecutionBudgetTracker(
      context.getMutable().executionState.budget,
    );
    const execController = new AbortController();
    const execTimer = setTimeout(
      () => execController.abort(),
      limits.executionTimeoutMs,
    );
    const combinedSignal = signal ?? execController.signal;

    try {
      for (let round = 0; round < 16; round++) {
        if (combinedSignal.aborted) {
          context.getMutable().executionState.finishReason = 'timeout';
          limitations.push({
            code: 'EXECUTION_TIMEOUT',
            message: 'Supervised execution timed out',
          });
          break;
        }

        if (Date.now() - started > limits.executionTimeoutMs) {
          context.getMutable().executionState.finishReason = 'timeout';
          limitations.push({
            code: 'EXECUTION_TIMEOUT',
            message: 'Supervised execution timed out',
          });
          break;
        }

        if (tracker.isExhausted()) {
          context.getMutable().executionState.finishReason = 'budget_exhausted';
          limitations.push({
            code: 'BUDGET_EXHAUSTED',
            message: 'Model call or token budget exhausted',
          });
          break;
        }

        const availableCapabilities = [
          ...new Set(registry.list().flatMap((s) => [...s.capabilities])),
        ];

        const plan = strategy.plan({
          operation,
          noModel,
          context: context.view(),
          availableCapabilities,
          limits,
        });

        if (plan.done || plan.tasks.length === 0) {
          const reason =
            plan.reason === 'planned' ? 'complete' : plan.reason;
          context.getMutable().executionState.finishReason =
            reason as SupervisorFinishReason;
          if (plan.reason === 'budget_exhausted') {
            limitations.push({
              code: 'BUDGET_EXHAUSTED',
              message: 'Model call or token budget exhausted',
            });
          }
          if (plan.reason === 'pending_review') {
            limitations.push({
              code: 'PENDING_REVIEW',
              message:
                'Findings remain unreviewed; report will omit unpublished proposals',
            });
          }
          break;
        }

        let ready = this.readyTasks(plan.tasks, context);
        if (ready.length === 0) {
          context.getMutable().executionState.finishReason = 'no_runnable_tasks';
          break;
        }

        // Reserve LLM capacity before launching parallel work.
        ready = this.fitWaveToBudget(ready, tracker, noModel);
        if (ready.length === 0) {
          context.getMutable().executionState.finishReason = 'budget_exhausted';
          limitations.push({
            code: 'BUDGET_EXHAUSTED',
            message: 'Insufficient remaining model-call budget for next wave',
          });
          break;
        }

        const llmSlots = ready.filter(
          (t) => !noModel && isLlmCapableTask(t.kind),
        ).length;
        if (llmSlots > 0) {
          tracker.reserve(llmSlots);
        }

        const contributions = await Promise.all(
          ready.map((task) =>
            this.runTask({
              task,
              context,
              registry,
              limits,
              logger,
              operation,
              signal: combinedSignal,
            }),
          ),
        );

        // Serialized merges — never silently rewrite basedOnVersion.
        for (const item of contributions) {
          if (!item) continue;
          const { specialist, task, contribution, error, contextVersion } =
            item;

          const specialistStatus = error ? 'failed' : 'completed';
          const spentCalls =
            contribution?.execution.modelCalls ??
            (error && isLlmCapableTask(task.kind) && !noModel ? 1 : 0);
          const spentTokens = contribution?.execution.estimatedTokens ?? 0;

          this.recordSpecialist(context, {
            specialistId: specialist.id,
            taskId: task.taskId,
            status: specialistStatus,
            error,
            modelCalls: spentCalls,
            estimatedTokens: spentTokens,
            latencyMs: contribution?.execution.latencyMs ?? 0,
          });

          // Charge execution budget before merge — rejected merges keep the cost.
          if (spentCalls > 0 || spentTokens > 0) {
            tracker.commit({
              modelCalls: spentCalls,
              estimatedTokens: spentTokens,
              tokenAccounting: 'estimated',
            });
          }
          // Unused reserved LLM slots are released at end of wave.

          if (task.kind === 'revise_finding') {
            metrics.revisionAttempts += 1;
          }

          if (error || !contribution) {
            limitations.push({
              code: 'SPECIALIST_FAILED',
              message: `${specialist.id}: ${error ?? 'no contribution'}`,
            });
            logger?.log({
              operation: operation === 'query' ? 'explain' : operation,
              latencyMs: contribution?.execution.latencyMs ?? 0,
              result: 'error',
              specialistResult: specialistStatus,
              mergeStatus: 'skipped',
              executionId: context.executionId,
              specialistId: specialist.id,
              taskId: task.taskId,
              findingId: task.targetFindingId,
              contextVersion,
              message: error ?? 'no contribution',
            });
            const failKey = taskIdempotencyKey({
              specialistId: specialist.id,
              taskId: task.taskId,
              basedOnVersion: contextVersion,
              feedback: task.feedback,
              reviewRounds: this.reviewRoundsFor(task, context),
            });
            context.getMutable().executionState.completedTaskKeys.push(failKey);
            continue;
          }

          if (specialist.id === 'evidence-reviewer') {
            const decisions = parseReviewDecisions(contribution);
            const data = context.getMutable();
            const reviewedAt = data.contextVersion;
            const applied = applyReviewDecisionsToContext(
              data.claims,
              data.hypotheses,
              decisions,
              specialist.id,
              reviewedAt,
              limits.maxReviewRounds,
            );
            data.claims = applied.claims;
            data.hypotheses = applied.hypotheses;
            context.markReviewed(reviewedAt);

            const debugReviews =
              process.env.CORELIVE_ANALYSIS_DEBUG === '1';
            for (const d of decisions) {
              if (d.status === 'Accepted') metrics.acceptedFindings += 1;
              if (d.status === 'Rejected') metrics.rejectedFindings += 1;
              if (debugReviews) {
                const matches = [...data.claims, ...data.hypotheses].filter(
                  (e) => e.findingId === d.findingId,
                );
                const entry =
                  matches.find((e) => e.status !== 'Superseded') ??
                  matches[matches.length - 1];
                const fieldFromFinding =
                  entry?.finding.kind === 'hypothesis'
                    ? entry.finding.field
                    : undefined;
                logger?.log({
                  operation: operation === 'query' ? 'explain' : operation,
                  latencyMs: 0,
                  result: 'ok',
                  executionId: context.executionId,
                  specialistId: specialist.id,
                  taskId: task.taskId,
                  findingId: d.findingId,
                  field: d.field ?? fieldFromFinding,
                  reviewStatus: entry?.status ?? d.status,
                  reason: d.reason.slice(0, 200),
                  reviewRounds: entry?.reviewRounds,
                  contextVersion: reviewedAt,
                });
              }
            }

            const unresolved = [
              ...data.claims,
              ...data.hypotheses,
            ].filter((e) => e.status === 'RevisionRequested');
            if (
              unresolved.some((e) => e.reviewRounds >= limits.maxReviewRounds)
            ) {
              limitations.push({
                code: 'REVIEW_UNRESOLVED',
                message:
                  'One or more findings exhausted review rounds without acceptance',
              });
            }
          }

          const stamped: AgentContribution = {
            ...contribution,
            originalBasedOnVersion:
              contribution.originalBasedOnVersion ??
              contribution.basedOnVersion,
          };
          const merged = await this.merger.merge(context, stamped);
          const mergeStatus = merged.ok
            ? 'ok'
            : merged.code === 'VERSION_CONFLICT'
              ? 'conflict'
              : 'rejected';

          if (!merged.ok) {
            metrics.mergeRejected += 1;
            if (merged.code === 'VERSION_CONFLICT') {
              metrics.mergeConflicts += 1;
            }
            limitations.push({
              code: 'MERGE_REJECTED',
              message: `${merged.code}: ${merged.reason}`,
            });
            logger?.log({
              operation: operation === 'query' ? 'explain' : operation,
              latencyMs: contribution.execution.latencyMs,
              result: 'invalid',
              specialistResult: contribution.execution.status,
              mergeStatus,
              rebaseStatus: contribution.rebasedFromVersion
                ? 'attempted'
                : 'none',
              executionId: context.executionId,
              specialistId: specialist.id,
              taskId: task.taskId,
              findingId: task.targetFindingId,
              contextVersion,
              reviewFeedbackHash: task.feedback
                ? taskIdempotencyKey({
                    specialistId: specialist.id,
                    taskId: 'feedback',
                    basedOnVersion: 0,
                    feedback: task.feedback,
                  }).slice(-12)
                : undefined,
              message: `${merged.code}: ${merged.reason}`.slice(0, 120),
            });
            if (task.kind !== 'revise_finding') {
              const key = taskIdempotencyKey({
                specialistId: specialist.id,
                taskId: task.taskId,
                basedOnVersion: contextVersion,
                feedback: task.feedback,
                reviewRounds: this.reviewRoundsFor(task, context),
              });
              context.getMutable().executionState.completedTaskKeys.push(key);
            } else {
              metrics.duplicateRevisionsAvoided += 0;
            }
            continue;
          }

          const key = taskIdempotencyKey({
            specialistId: specialist.id,
            taskId: task.taskId,
            basedOnVersion: contextVersion,
            feedback: task.feedback,
            reviewRounds: this.reviewRoundsFor(task, context),
          });
          context.getMutable().executionState.completedTaskKeys.push(key);

          logger?.log({
            operation: operation === 'query' ? 'explain' : operation,
            latencyMs: contribution.execution.latencyMs,
            result: 'ok',
            specialistResult: contribution.execution.status,
            mergeStatus: 'ok',
            rebaseStatus: merged.rebased ? 'rebased' : 'none',
            executionId: context.executionId,
            specialistId: specialist.id,
            taskId: task.taskId,
            findingId: task.targetFindingId,
            contextVersion: merged.contextVersion,
            modelCalls: contribution.execution.modelCalls,
            finishReason: undefined,
            message: undefined,
          });
        }

        // Drop any leftover reservation from the wave.
        if (tracker.reservedModelCalls > 0) {
          tracker.releaseUnused(tracker.reservedModelCalls);
        }
      }

      if (!context.getMutable().executionState.finishReason) {
        context.getMutable().executionState.finishReason = 'complete';
      }
    } finally {
      clearTimeout(execTimer);
    }

    if (tracker.hasEstimatedTokens) {
      limitations.push({
        code: 'TOKENS_ESTIMATED',
        message:
          'Token usage includes estimates; measured prompt/completion tokens were not always available',
      });
    }

    const data = context.getMutable();
    const budget = data.executionState.budget;
    metrics.modelCalls = budget.modelCallsUsed;
    metrics.latencyMs = Date.now() - started;
    metrics.pendingRevisionFindings = [
      ...data.claims,
      ...data.hypotheses,
    ].filter((e) => e.status === 'RevisionRequested').length;
    metrics.acceptedFindings = Math.max(
      metrics.acceptedFindings,
      [...data.claims, ...data.hypotheses].filter((e) => e.status === 'Accepted')
        .length,
    );
    metrics.rejectedFindings = Math.max(
      metrics.rejectedFindings,
      [...data.claims, ...data.hypotheses].filter(
        (e) => e.status === 'Rejected' || e.status === 'Superseded',
      ).length,
    );

    return {
      context,
      finishReason: data.executionState.finishReason ?? 'complete',
      modelCalls: budget.modelCallsUsed,
      estimatedTokens: budget.estimatedTokensUsed,
      limitations,
      metrics,
    };
  }

  /**
   * Keep as many non-LLM tasks as possible; for LLM-capable tasks, take only
   * what remaining call budget can afford (deterministic order preserved).
   */
  private fitWaveToBudget(
    ready: SpecialistTask[],
    tracker: ExecutionBudgetTracker,
    noModel: boolean,
  ): SpecialistTask[] {
    if (noModel) return ready;
    const remaining = tracker.remainingCalls();
    const out: SpecialistTask[] = [];
    let llmTaken = 0;
    for (const task of ready) {
      if (!isLlmCapableTask(task.kind)) {
        out.push(task);
        continue;
      }
      if (llmTaken < remaining) {
        out.push(task);
        llmTaken += 1;
      }
    }
    return out;
  }

  private reviewRoundsFor(
    task: SpecialistTask,
    context: SharedReasoningContext,
  ): number {
    if (!task.targetFindingId) return 0;
    const entry =
      context.getMutable().claims.find((c) => c.findingId === task.targetFindingId) ??
      context
        .getMutable()
        .hypotheses.find((h) => h.findingId === task.targetFindingId);
    return entry?.reviewRounds ?? 0;
  }

  private readyTasks(
    tasks: SpecialistTask[],
    context: SharedReasoningContext,
  ): SpecialistTask[] {
    // Only successful completions satisfy dependsOn — failed tasks do not.
    const completedTaskIds = new Set(
      context
        .getMutable()
        .executionState.specialists.filter((s) => s.status === 'completed')
        .map((s) => s.taskId),
    );
    const ready = tasks.filter((t) =>
      t.dependsOn.every((dep) => completedTaskIds.has(dep)),
    );
    // Defense: never run Evidence Reviewer alongside revise_finding, and at
    // most one dependent revision per wave (avoid stale-context parallel work).
    const revises = ready.filter((t) => t.kind === 'revise_finding');
    if (revises.length > 0) {
      return [revises[0]!];
    }
    return ready.filter((t) => t.kind !== 'revise_finding');
  }

  private async runTask(input: {
    task: SpecialistTask;
    context: SharedReasoningContext;
    registry: SpecialistRegistry;
    limits: AnalysisLimits;
    logger?: AnalysisLogger;
    operation: PlanningOperation;
    signal: AbortSignal;
  }): Promise<{
    specialist: Specialist;
    task: SpecialistTask;
    contribution: AgentContribution | null;
    contextVersion: number;
    error?: string;
  } | null> {
    const handlers = input.registry.selectForTask(
      input.task,
      input.context.view(),
    );
    const specialist = handlers[0];
    if (!specialist) {
      input.logger?.log({
        operation: input.operation === 'query' ? 'explain' : input.operation,
        latencyMs: 0,
        result: 'skipped',
        message: `No specialist for ${input.task.kind}`,
        executionId: input.context.executionId,
        contextVersion: input.context.contextVersion,
      });
      return null;
    }

    const view = input.context.view();
    const contextVersion = view.contextVersion;
    try {
      const contribution = await withTimeout(
        specialist.execute(input.task, view),
        input.limits.specialistTimeoutMs,
        input.signal,
      );
      // Specialist completion only — mergeStatus is logged after ContributionMerger.
      // Never dump review decision payloads or source excerpts into logs.
      const safeMessage =
        specialist.id === 'evidence-reviewer'
          ? undefined
          : contribution.execution.message
              ?.replace(/\s+/g, ' ')
              .slice(0, 120);
      input.logger?.log({
        operation: input.operation === 'query' ? 'explain' : input.operation,
        latencyMs: contribution.execution.latencyMs,
        result: contribution.execution.status,
        specialistResult: contribution.execution.status,
        mergeStatus: 'skipped',
        executionId: input.context.executionId,
        specialistId: specialist.id,
        taskId: input.task.taskId,
        findingId: input.task.targetFindingId,
        contextVersion,
        modelCalls: contribution.execution.modelCalls,
        message: safeMessage,
      });
      return { specialist, task: input.task, contribution, contextVersion };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      input.logger?.log({
        operation: input.operation === 'query' ? 'explain' : input.operation,
        latencyMs: 0,
        result: 'error',
        specialistResult: 'error',
        mergeStatus: 'skipped',
        executionId: input.context.executionId,
        specialistId: specialist.id,
        taskId: input.task.taskId,
        findingId: input.task.targetFindingId,
        contextVersion,
        message,
      });
      return {
        specialist,
        task: input.task,
        contribution: null,
        contextVersion,
        error: message,
      };
    }
  }

  private recordSpecialist(
    context: SharedReasoningContext,
    record: SpecialistExecutionRecord,
  ): void {
    context.getMutable().executionState.specialists.push(record);
  }
}
