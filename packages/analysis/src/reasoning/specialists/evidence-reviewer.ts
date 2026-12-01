import { randomUUID } from 'node:crypto';

import { EdgeType } from '@corelive/domain';

import {
  validateClaimsAgainstGraph,
  type AuthorizedIds,
  type AuthorizedRelation,
} from '../../specialist/output-validator.js';
import {
  applyReviewDecision,
  markUnderReview,
} from '../reasoning-ledger.js';
import type {
  Specialist,
  SpecialistTask,
} from '../specialist-registry.js';
import type {
  AgentContribution,
  LedgerEntry,
  ReadonlySharedReasoningContext,
  RelationFinding,
} from '../types.js';
import { relationFindingToClaim } from '../types.js';

/**
 * Deterministic evidence reviewer. Never certifies facts via a second LLM.
 * Functional hypotheses stay hypotheses even when line ranges are present.
 */
export class EvidenceReviewer implements Specialist {
  readonly id = 'evidence-reviewer';
  readonly capabilities = ['evidence_review'] as const;

  canHandle(
    request: SpecialistTask,
    _context: ReadonlySharedReasoningContext,
  ): boolean {
    return request.kind === 'review_evidence';
  }

  async execute(
    task: SpecialistTask,
    context: ReadonlySharedReasoningContext,
  ): Promise<AgentContribution> {
    const started = Date.now();
    void task;

    const seed = context.analysisSeed;
    const relations: AuthorizedRelation[] = (
      seed?.authorizedRelations ??
      context.observedFacts.relations.map((r) => ({
        edgeId: r.edgeId,
        sourceId: r.sourceId,
        targetId: r.targetId,
        type: r.type as EdgeType,
        evidenceIds: r.evidenceIds,
      }))
    ).map((r) => ({
      edgeId: r.edgeId,
      sourceId: r.sourceId,
      targetId: r.targetId,
      type: (typeof r.type === 'string' ? r.type : String(r.type)) as EdgeType,
      evidenceIds: r.evidenceIds,
    }));

    const authorized: AuthorizedIds = seed
      ? {
          nodeIds: new Set(seed.authorizedIds.nodeIds),
          edgeIds: new Set(seed.authorizedIds.edgeIds),
          evidenceIds: new Set(seed.authorizedIds.evidenceIds),
        }
      : {
          nodeIds: new Set([
            context.observedFacts.nodeId,
            ...context.observedFacts.relations.flatMap((r) => [
              r.sourceId,
              r.targetId,
            ]),
          ]),
          edgeIds: new Set(
            context.observedFacts.relations.map((r) => r.edgeId),
          ),
          evidenceIds: new Set([
            ...context.observedFacts.evidenceIds,
            ...context.evidenceRegistry.keys(),
          ]),
        };

    const decisions: Array<{
      findingId: string;
      status: 'Accepted' | 'RevisionRequested' | 'Rejected';
      reason: string;
    }> = [];

    const reviewable = [
      ...context.claims,
      ...context.hypotheses,
    ].filter(
      (e) =>
        e.status === 'Proposed' ||
        e.status === 'Revised' ||
        e.status === 'UnderReview',
    );

    for (const entry of reviewable) {
      if (entry.finding.kind === 'relation') {
        decisions.push(
          this.reviewRelation(entry, relations, authorized),
        );
      } else {
        decisions.push(this.reviewHypothesis(entry, authorized, seed));
      }
    }

    // Reviewer contributions carry no new findings — decisions are applied
    // by the supervisor via applyReviewToContext. We encode decisions in
    // openQuestions/limitations for audit and return structured metadata.
    return {
      contributionId: randomUUID(),
      specialistId: this.id,
      snapshotId: context.snapshotId,
      basedOnVersion: context.contextVersion,
      findings: [],
      evidenceRefs: [],
      openQuestions: decisions
        .filter((d) => d.status === 'RevisionRequested')
        .map((d) => ({
          id: `q-${d.findingId}`,
          text: d.reason,
          relatedFindingIds: [d.findingId],
          sourceSpecialistId: this.id,
        })),
      limitations: decisions
        .filter((d) => d.status === 'Rejected')
        .map((d) => ({
          code: 'EVIDENCE_REJECTED',
          message: `${d.findingId}: ${d.reason}`,
        })),
      execution: {
        status: 'ok',
        latencyMs: Date.now() - started,
        modelCalls: 0,
        estimatedTokens: 0,
        message: JSON.stringify(decisions),
      },
    };
  }

  private reviewRelation(
    entry: LedgerEntry,
    relations: AuthorizedRelation[],
    authorized: AuthorizedIds,
  ): {
    findingId: string;
    status: 'Accepted' | 'RevisionRequested' | 'Rejected';
    reason: string;
  } {
    const finding = entry.finding as RelationFinding;
    const claim = relationFindingToClaim(finding);
    const check = validateClaimsAgainstGraph(
      [claim],
      relations,
      authorized,
    );
    if (!check.ok) {
      const reason = check.failures[0]?.message ?? 'Claim failed graph validation';
      // Unsupported → Rejected; fixable evidence issues → RevisionRequested
      const fixable = check.failures.some(
        (f) =>
          f.key.startsWith('missing_evidence:') ||
          f.key.startsWith('unauthorized_evidence:') ||
          f.key.startsWith('unsupported_claim_evidence:'),
      );
      return {
        findingId: entry.findingId,
        status: fixable ? 'RevisionRequested' : 'Rejected',
        reason,
      };
    }
    return {
      findingId: entry.findingId,
      status: 'Accepted',
      reason: 'Matches authorizedRelations with supporting evidence',
    };
  }

  private reviewHypothesis(
    entry: LedgerEntry,
    authorized: AuthorizedIds,
    seed: ReadonlySharedReasoningContext['analysisSeed'],
  ): {
    findingId: string;
    status: 'Accepted' | 'RevisionRequested' | 'Rejected';
    reason: string;
  } {
    const finding = entry.finding;
    if (finding.kind !== 'hypothesis') {
      return {
        findingId: entry.findingId,
        status: 'Rejected',
        reason: 'Expected hypothesis finding',
      };
    }

    if (finding.evidenceRefs.length < 1) {
      return {
        findingId: entry.findingId,
        status: 'RevisionRequested',
        reason: 'Hypothesis requires at least one evidenceRef',
      };
    }

    const allowed = new Set([
      ...authorized.nodeIds,
      ...authorized.edgeIds,
      ...authorized.evidenceIds,
    ]);
    for (const ref of finding.evidenceRefs) {
      if (!allowed.has(ref)) {
        return {
          findingId: entry.findingId,
          status: 'Rejected',
          reason: `Unauthorized evidence ref: ${ref}`,
        };
      }
    }

    if (finding.field === 'motivation' && seed?.rationale === null) {
      return {
        findingId: entry.findingId,
        status: 'Rejected',
        reason: 'motivation must be null when observed.rationale is null',
      };
    }

    // Functional statements remain hypotheses — accepted as publishable
    // hypotheses, never promoted to observed facts.
    return {
      findingId: entry.findingId,
      status: 'Accepted',
      reason:
        'Hypothesis has authorized evidence refs (remains epistemic hypothesis)',
    };
  }
}

export type ReviewDecisionPayload = {
  findingId: string;
  status: 'Accepted' | 'RevisionRequested' | 'Rejected';
  reason: string;
};

export function parseReviewDecisions(
  contribution: AgentContribution,
): ReviewDecisionPayload[] {
  if (!contribution.execution.message) return [];
  try {
    const parsed = JSON.parse(contribution.execution.message) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (d): d is ReviewDecisionPayload =>
        !!d &&
        typeof d === 'object' &&
        typeof (d as ReviewDecisionPayload).findingId === 'string' &&
        typeof (d as ReviewDecisionPayload).status === 'string' &&
        typeof (d as ReviewDecisionPayload).reason === 'string',
    );
  } catch {
    return [];
  }
}

/**
 * Apply reviewer decisions onto the mutable context ledger.
 * Kept separate so ContributionMerger never auto-accepts proposals.
 */
export function applyReviewDecisionsToContext(
  claims: LedgerEntry[],
  hypotheses: LedgerEntry[],
  decisions: ReviewDecisionPayload[],
  reviewerId: string,
  atVersion: number,
  maxReviewRounds: number,
): { claims: LedgerEntry[]; hypotheses: LedgerEntry[] } {
  const byId = new Map<string, { list: 'claims' | 'hypotheses'; index: number }>();
  claims.forEach((c, index) => byId.set(c.findingId, { list: 'claims', index }));
  hypotheses.forEach((h, index) =>
    byId.set(h.findingId, { list: 'hypotheses', index }),
  );

  const nextClaims = [...claims];
  const nextHypos = [...hypotheses];

  for (const decision of decisions) {
    const loc = byId.get(decision.findingId);
    if (!loc) continue;
    const list = loc.list === 'claims' ? nextClaims : nextHypos;
    let entry = list[loc.index]!;
    entry = markUnderReview(entry, atVersion, reviewerId);
    const applied = applyReviewDecision(
      entry,
      {
        findingId: decision.findingId,
        nextStatus: decision.status,
        reason: decision.reason,
        reviewerId,
        atVersion,
      },
      { maxReviewRounds },
    );
    if (applied.ok) {
      list[loc.index] = applied.entry;
    }
  }

  return { claims: nextClaims, hypotheses: nextHypos };
}
