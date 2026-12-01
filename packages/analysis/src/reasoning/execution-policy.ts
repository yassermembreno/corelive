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
    | 'complete';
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

function feedbackHash(feedback: string | undefined): string {
  if (!feedback) return 'none';
  return createHash('sha256').update(feedback).digest('hex').slice(0, 12);
}

export function taskIdempotencyKey(input: {
  specialistId: string;
  taskId: string;
  basedOnVersion: number;
  feedback?: string;
}): string {
  return [
    input.specialistId,
    input.taskId,
    String(input.basedOnVersion),
    feedbackHash(input.feedback),
  ].join('::');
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
    const specialistsRun = new Set(
      context.executionState.specialists
        .filter((s) => s.status === 'completed' || s.status === 'failed')
        .map((s) => s.specialistId),
    );

    const tasks: SpecialistTask[] = [];
    const acceptedDeps = publishableEntries(context.claims).length > 0;
    const acceptedCode =
      publishableEntries(context.hypotheses).some(
        (h) =>
          h.finding.kind === 'hypothesis' &&
          (h.finding.field === 'behavior' ||
            h.finding.field === 'responsibility'),
      ) || context.contributions.some((c) => c.specialistId === 'code');

    // Initial wave: dependency (always deterministic) and code (if model allowed).
    const needsDependency =
      candidates.includes('dependency') && !specialistsRun.has('dependency');
    const needsCode =
      candidates.includes('code') &&
      !noModel &&
      !specialistsRun.has('code');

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

    // Impact only after dependency has completed (and preferably code findings).
    if (
      candidates.includes('impact') &&
      !noModel &&
      !specialistsRun.has('impact') &&
      specialistsRun.has('dependency') &&
      (acceptedCode ||
        acceptedDeps ||
        specialistsRun.has('code') ||
        !candidates.includes('code'))
    ) {
      tasks.push({
        taskId: 'impact-initial',
        kind: 'analyze_impact',
        requiredCapabilities: ['impact'],
        dependsOn: [],
      });
    }

    // Evidence review after proposing specialists have contributed.
    const hasProposals =
      context.claims.some(
        (c) =>
          c.status === 'Proposed' ||
          c.status === 'Revised' ||
          c.status === 'UnderReview',
      ) ||
      context.hypotheses.some(
        (c) =>
          c.status === 'Proposed' ||
          c.status === 'Revised' ||
          c.status === 'UnderReview',
      );

    const reviewAlreadyDone = specialistsRun.has('evidence-reviewer');
    if (
      candidates.includes('evidence_review') &&
      hasProposals &&
      !reviewAlreadyDone &&
      (specialistsRun.has('dependency') ||
        specialistsRun.has('code') ||
        specialistsRun.has('impact') ||
        (!needsDependency && !needsCode))
    ) {
      const deps: string[] = [];
      if (needsDependency) deps.push('dep-initial');
      if (needsCode) deps.push('code-initial');
      tasks.push({
        taskId: 'review-initial',
        kind: 'review_evidence',
        requiredCapabilities: ['evidence_review'],
        dependsOn: deps,
      });
    }

    // Revisions: at most one revision task per claim.
    const needingRevision = entriesNeedingRevision(
      [...context.claims, ...context.hypotheses],
      limits.maxReviewRounds,
    );
    for (const entry of needingRevision) {
      if (entry.reviewRounds > limits.maxReviewRounds) {
        continue;
      }
      const taskId = `revise-${entry.findingId}`;
      const key = taskIdempotencyKey({
        specialistId: entry.specialistId,
        taskId,
        basedOnVersion: context.contextVersion,
        feedback: entry.reviewFeedback,
      });
      if (completed.has(key)) {
        continue;
      }
      // Only one revision task per finding id in this plan.
      if (tasks.some((t) => t.targetFindingId === entry.findingId)) {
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
    }

    // Filter tasks already completed by idempotency (initial tasks).
    const filtered = tasks.filter((t) => {
      // For initial tasks, skip if specialist already ran that taskId.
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
