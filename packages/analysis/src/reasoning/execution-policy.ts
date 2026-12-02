import { createHash } from 'node:crypto';

import type { AnalysisLimits } from '../contracts/limits.js';
import {
  entriesNeedingRevision,
  isParticipationNullFeedback,
  publishableEntries,
  reviseFieldPriority,
} from './reasoning-ledger.js';
import type {
  Capability,
  SpecialistTask,
  SpecialistTaskKind,
} from './specialist-registry.js';
import type { ReadonlySharedReasoningContext } from './types.js';

export type PlanningOperation = 'query' | 'explain' | 'impact';

export type PlanningInput = {
  operation: PlanningOperation;
  noModel: boolean;
  context: ReadonlySharedReasoningContext;
  availableCapabilities: readonly Capability[];
  limits: Pick<
    AnalysisLimits,
    | 'maxModelCalls'
    | 'maxEstimatedTokens'
    | 'maxReviewRounds'
  >;
};

export type PlanningResult = {
  tasks: SpecialistTask[];
  done: boolean;
  reason:
    | 'planned'
    | 'query_no_specialists'
    | 'no_runnable_tasks'
    | 'budget_exhausted'
    | 'review_rounds_exhausted'
    | 'complete'
    | 'pending_review';
};

export type PlanningStrategy = {
  plan(input: PlanningInput): PlanningResult;
};

const DEFAULT_CANDIDATES: Record<
  PlanningOperation,
  readonly Capability[]
> = {
  query: [],
  explain: ['dependency', 'code', 'evidence_review'],
  impact: ['dependency', 'code', 'impact', 'evidence_review'],
};

function taskKindForCapability(cap: Capability): SpecialistTaskKind | null {
  switch (cap) {
    case 'dependency':
      return 'analyze_dependencies';
    case 'code':
      return 'analyze_code';
    case 'impact':
      return 'analyze_impact';
    case 'evidence_review':
      return 'review_evidence';
    case 'query':
      return null;
    default:
      return null;
  }
}

void taskKindForCapability;

function feedbackHash(feedback: string | undefined): string {
  if (!feedback) return 'none';
  return createHash('sha256').update(feedback).digest('hex').slice(0, 12);
}

export function taskIdempotencyKey(input: {
  specialistId: string;
  taskId: string;
  basedOnVersion: number;
  feedback?: string;
  reviewRounds?: number;
}): string {
  return [
    input.specialistId,
    input.taskId,
    String(input.basedOnVersion),
    `r${input.reviewRounds ?? 0}`,
    feedbackHash(input.feedback),
  ].join('::');
}

function specialistCompleted(
  context: ReadonlySharedReasoningContext,
  specialistId: string,
): boolean {
  return context.executionState.specialists.some(
    (s) => s.specialistId === specialistId && s.status === 'completed',
  );
}

function specialistFailed(
  context: ReadonlySharedReasoningContext,
  specialistId: string,
): boolean {
  return context.executionState.specialists.some(
    (s) => s.specialistId === specialistId && s.status === 'failed',
  );
}

function specialistRan(
  context: ReadonlySharedReasoningContext,
  specialistId: string,
): boolean {
  return context.executionState.specialists.some(
    (s) =>
      s.specialistId === specialistId &&
      (s.status === 'completed' || s.status === 'failed'),
  );
}

function pendingReviewEntries(
  context: ReadonlySharedReasoningContext,
): boolean {
  return [...context.claims, ...context.hypotheses].some(
    (c) =>
      c.status === 'Proposed' ||
      c.status === 'Revised' ||
      c.status === 'UnderReview',
  );
}

function findingsNeedReview(context: ReadonlySharedReasoningContext): boolean {
  if (!pendingReviewEntries(context)) return false;
  // Any reviewable finding whose proposal/revision happened after the last
  // completed review requires another pass.
  return [...context.claims, ...context.hypotheses].some((entry) => {
    if (
      entry.status !== 'Proposed' &&
      entry.status !== 'Revised' &&
      entry.status !== 'UnderReview'
    ) {
      return false;
    }
    const introducedAt = entry.history[0]?.atVersion ?? 0;
    const lastChange =
      entry.history[entry.history.length - 1]?.atVersion ?? introducedAt;
    return lastChange > context.reviewedContextVersion;
  });
}

/**
 * Deterministic planning. Candidate sets are defaults, not obligations.
 * LLM-based planning can implement PlanningStrategy later without coupling.
 */
export class DeterministicPlanningStrategy implements PlanningStrategy {
  plan(input: PlanningInput): PlanningResult {
    const { operation, noModel, context, availableCapabilities, limits } =
      input;
    const budget = context.executionState.budget;

    if (operation === 'query') {
      return { tasks: [], done: true, reason: 'query_no_specialists' };
    }

    if (
      budget.modelCallsUsed >= limits.maxModelCalls ||
      budget.estimatedTokensUsed >= limits.maxEstimatedTokens
    ) {
      return {
        tasks: [],
        done: true,
        reason: 'budget_exhausted',
      };
    }

    const available = new Set(availableCapabilities);
    const candidates = DEFAULT_CANDIDATES[operation].filter((c) =>
      available.has(c),
    );

    const completed = new Set(context.executionState.completedTaskKeys);
    const tasks: SpecialistTask[] = [];

    const depDone = specialistCompleted(context, 'dependency');
    const depFailed = specialistFailed(context, 'dependency');
    const depRan = specialistRan(context, 'dependency');
    const codeDone = specialistCompleted(context, 'code');
    const codeRan = specialistRan(context, 'code');
    const impactDone = specialistCompleted(context, 'impact');
    const impactRan = specialistRan(context, 'impact');

    // Wave 1: dependency (always) and code (if model allowed) in parallel.
    const needsDependency =
      candidates.includes('dependency') && !depRan;
    const needsCode =
      candidates.includes('code') && !noModel && !codeRan;

    if (needsDependency) {
      tasks.push({
        taskId: 'dep-initial',
        kind: 'analyze_dependencies',
        requiredCapabilities: ['dependency'],
        dependsOn: [],
      });
    }

    if (needsCode) {
      tasks.push({
        taskId: 'code-initial',
        kind: 'analyze_code',
        requiredCapabilities: ['code'],
        dependsOn: [],
      });
    }

    // Wave 2: Impact only after dependency completed successfully.
    // Failed dependency does not satisfy the gate. Code absence (--no-model)
    // does not block; a failed code run also does not invent functional results.
    const impactEligible =
      candidates.includes('impact') &&
      !noModel &&
      !impactRan &&
      depDone &&
      !depFailed &&
      (codeDone || codeRan || noModel || !candidates.includes('code'));

    if (impactEligible) {
      tasks.push({
        taskId: 'impact-initial',
        kind: 'analyze_impact',
        requiredCapabilities: ['impact'],
        dependsOn: [],
      });
    }

    // Wave 3: mutually exclusive revise vs evidence-review phases.
    // A failed dependency does not keep Impact "pending" forever.
    const impactStillPending =
      candidates.includes('impact') &&
      !noModel &&
      !impactRan &&
      !depFailed &&
      (needsDependency || depDone || impactEligible);

    const proposingWavesDone =
      !needsDependency &&
      !needsCode &&
      !impactEligible &&
      !impactStillPending &&
      (depDone || codeDone || impactDone || depFailed || codeRan);

    const needingRevision = entriesNeedingRevision(
      [...context.claims, ...context.hypotheses],
      limits.maxReviewRounds,
    )
      .filter((entry) => {
        // participation + "use null" feedback: close deterministically (supervisor),
        // never spend an LLM revise.
        if (
          entry.finding.kind === 'hypothesis' &&
          entry.finding.field === 'participation' &&
          isParticipationNullFeedback(entry.reviewFeedback)
        ) {
          return false;
        }
        return true;
      })
      .slice()
      .sort((a, b) => {
        const fa =
          a.finding.kind === 'hypothesis' ? a.finding.field : undefined;
        const fb =
          b.finding.kind === 'hypothesis' ? b.finding.field : undefined;
        return reviseFieldPriority(fa) - reviseFieldPriority(fb);
      });

    // Collect at most one executable revise_finding for this wave.
    const reviseTasks: SpecialistTask[] = [];
    if (proposingWavesDone) {
      for (const entry of needingRevision) {
        if (entry.reviewRounds > limits.maxReviewRounds) {
          continue;
        }
        const taskId = `revise-${entry.findingId}-r${entry.reviewRounds}`;
        const key = taskIdempotencyKey({
          specialistId: entry.specialistId,
          taskId,
          basedOnVersion: context.contextVersion,
          feedback: entry.reviewFeedback,
          reviewRounds: entry.reviewRounds,
        });
        if (completed.has(key)) {
          continue;
        }
        // Skip taskIds already finished in this execution — otherwise a later
        // finding at the same round never runs after an earlier peer's revise.
        const taskIdDone = context.executionState.specialists.some(
          (s) =>
            s.taskId === taskId &&
            (s.status === 'completed' || s.status === 'failed'),
        );
        if (taskIdDone) {
          continue;
        }
        const inFlight = context.executionState.specialists.some(
          (s) =>
            s.specialistId === entry.specialistId &&
            s.taskId === taskId &&
            (s.status === 'pending' || s.status === 'running'),
        );
        if (inFlight) {
          continue;
        }
        const cap: Capability =
          entry.specialistId === 'dependency'
            ? 'dependency'
            : entry.specialistId === 'impact'
              ? 'impact'
              : 'code';
        reviseTasks.push({
          taskId,
          kind: 'revise_finding',
          requiredCapabilities: [cap],
          targetFindingId: entry.findingId,
          feedback: entry.reviewFeedback,
          dependsOn: [],
        });
        // At most one dependent revision per wave.
        break;
      }
    }

    if (reviseTasks.length > 0) {
      // Phase: revisions only — never co-schedule Evidence Reviewer.
      tasks.push(...reviseTasks);
    }

    let filtered = tasks.filter((t) => {
      const already = context.executionState.specialists.some(
        (s) =>
          s.taskId === t.taskId &&
          (s.status === 'completed' || s.status === 'failed'),
      );
      return !already;
    });

    // If every revise was filtered (stale taskId / already completed), fall
    // through to Evidence Reviewer so Revised findings are not stranded.
    const needsReview =
      proposingWavesDone &&
      candidates.includes('evidence_review') &&
      findingsNeedReview(context);

    if (
      filtered.every((t) => t.kind !== 'revise_finding') &&
      needsReview
    ) {
      const reviewTask: SpecialistTask = {
        taskId: `review-v${context.contextVersion}`,
        kind: 'review_evidence',
        requiredCapabilities: ['evidence_review'],
        dependsOn: [],
      };
      const reviewAlready = context.executionState.specialists.some(
        (s) =>
          s.taskId === reviewTask.taskId &&
          (s.status === 'completed' || s.status === 'failed'),
      );
      if (!reviewAlready) {
        filtered = [reviewTask];
      }
    }

    if (filtered.length === 0) {
      // Prefer reviewing pending Revised/Proposed over declaring exhaustion.
      if (needsReview) {
        return {
          tasks: [],
          done: true,
          reason: 'pending_review',
        };
      }
      const exhaustedReviews =
        needingRevision.length > 0 &&
        needingRevision.every((e) => e.reviewRounds >= limits.maxReviewRounds);
      if (exhaustedReviews) {
        return {
          tasks: [],
          done: true,
          reason: 'review_rounds_exhausted',
        };
      }
      const hasAccepted =
        publishableEntries(context.claims).length > 0 ||
        publishableEntries(context.hypotheses).length > 0 ||
        context.contributions.length > 0;
      return {
        tasks: [],
        done: true,
        reason: hasAccepted ? 'complete' : 'no_runnable_tasks',
      };
    }

    return { tasks: filtered, done: false, reason: 'planned' };
  }
}

export function defaultCandidatesFor(
  operation: PlanningOperation,
): readonly Capability[] {
  return DEFAULT_CANDIDATES[operation];
}
