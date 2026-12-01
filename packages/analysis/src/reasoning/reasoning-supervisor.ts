import type { AnalysisLimits } from '../contracts/limits.js';
import type { AnalysisLogger } from '../logging.js';
import { ContributionMerger } from './contribution-merger.js';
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

export type SupervisorRunResult = {
  context: SharedReasoningContext;
  finishReason: SupervisorFinishReason;
  modelCalls: number;
  estimatedTokens: number;
  limitations: Array<{ code: string; message: string }>;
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

        const ready = this.readyTasks(plan.tasks, context);
        if (ready.length === 0) {
          context.getMutable().executionState.finishReason = 'no_runnable_tasks';
          break;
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

          this.recordSpecialist(context, {
            specialistId: specialist.id,
            taskId: task.taskId,
            status: error ? 'failed' : 'completed',
            error,
            modelCalls: contribution?.execution.modelCalls ?? 0,
            estimatedTokens: contribution?.execution.estimatedTokens ?? 0,
            latencyMs: contribution?.execution.latencyMs ?? 0,
          });

          const key = taskIdempotencyKey({
            specialistId: specialist.id,
            taskId: task.taskId,
            basedOnVersion: contextVersion,
            feedback: task.feedback,
          });
          context.getMutable().executionState.completedTaskKeys.push(key);

          if (error || !contribution) {
            limitations.push({
              code: 'SPECIALIST_FAILED',
              message: `${specialist.id}: ${error ?? 'no contribution'}`,
            });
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
          if (!merged.ok) {
            limitations.push({
              code: 'MERGE_REJECTED',
              message: `${merged.code}: ${merged.reason}`,
            });
          }
        }
      }

      if (!context.getMutable().executionState.finishReason) {
        context.getMutable().executionState.finishReason = 'complete';
      }
    } finally {
      clearTimeout(execTimer);
    }

    const budget = context.getMutable().executionState.budget;
    return {
      context,
      finishReason: context.getMutable().executionState.finishReason ?? 'complete',
      modelCalls: budget.modelCallsUsed,
      estimatedTokens: budget.estimatedTokensUsed,
      limitations,
    };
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
    return tasks.filter((t) =>
      t.dependsOn.every((dep) => completedTaskIds.has(dep)),
    );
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
      // Single centralized completion event — specialists must not also log ok.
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
        executionId: input.context.executionId,
        specialistId: specialist.id,
        contextVersion,
        message: safeMessage,
      });
      return { specialist, task: input.task, contribution, contextVersion };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      input.logger?.log({
        operation: input.operation === 'query' ? 'explain' : input.operation,
        latencyMs: 0,
        result: 'error',
        executionId: input.context.executionId,
        specialistId: specialist.id,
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
