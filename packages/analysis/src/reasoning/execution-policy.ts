import { createHash } from 'node:crypto';

import type { AnalysisLimits } from '../contracts/limits.js';
import {
  entriesNeedingRevision,
  publishableEntries,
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

    // Wave 3: Evidence review only after proposing waves are done and there
    // are findings introduced after the last reviewedContextVersion.
    // A failed dependency does not keep Impact "pending" forever.
    const impactStillPending =
      candidates.includes('impact') &&
      !noModel &&
      !impactRan &&
      !depFailed &&
      (needsDependency || depDone || impactEligible);

    const needsReview =
      candidates.includes('evidence_review') &&
      findingsNeedReview(context) &&
      !needsDependency &&
      !needsCode &&
      !impactEligible &&
      !impactStillPending &&
      (depDone || codeDone || impactDone || depFailed || codeRan);

    if (needsReview) {
      tasks.push({
        taskId: `review-v${context.contextVersion}`,
        kind: 'review_evidence',
        requiredCapabilities: ['evidence_review'],
        dependsOn: [],
      });
    }

    // Revisions: one revise_finding per finding+round; at most one per
    // specialistId in this wave (serialize Impact/Code revises).
    const needingRevision = entriesNeedingRevision(
      [...context.claims, ...context.hypotheses],
      limits.maxReviewRounds,
    );
    const reviseSpecialistsSeen = new Set<string>();
    for (const entry of needingRevision) {
      if (entry.reviewRounds > limits.maxReviewRounds) {
        continue;
      }
      if (reviseSpecialistsSeen.has(entry.specialistId)) {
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
      if (tasks.some((t) => t.targetFindingId === entry.findingId)) {
        continue;
      }
      // Deduplicate in-flight: skip if the same finding+round is already running.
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
      tasks.push({
        taskId,
        kind: 'revise_finding',
        requiredCapabilities: [cap],
        targetFindingId: entry.findingId,
        feedback: entry.reviewFeedback,
        dependsOn: [],
      });
      reviseSpecialistsSeen.add(entry.specialistId);
    }

    const filtered = tasks.filter((t) => {
      const already = context.executionState.specialists.some(
        (s) =>
          s.taskId === t.taskId &&
          (s.status === 'completed' || s.status === 'failed'),
      );
      return !already;
    });

    if (filtered.length === 0) {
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
      if (findingsNeedReview(context)) {
        return {
          tasks: [],
          done: true,
          reason: 'pending_review',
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
