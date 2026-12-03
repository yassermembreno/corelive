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
import {
  DeterministicSemanticReviewer,
  type ReviewReasonCode,
  type SemanticHypothesisReviewer,
} from './hypothesis-quality.js';

/**
 * Deterministic evidence reviewer. Never certifies facts via a second LLM.
 * Functional hypotheses stay hypotheses even when line ranges are present.
 */
export class EvidenceReviewer implements Specialist {
  readonly id = 'evidence-reviewer';
  readonly capabilities = ['evidence_review'] as const;
  private readonly semantic: SemanticHypothesisReviewer;

  constructor(semantic?: SemanticHypothesisReviewer) {
    this.semantic = semantic ?? new DeterministicSemanticReviewer();
  }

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
      field?: string;
      reasonCode?: ReviewReasonCode;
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

    const peerTexts = reviewable
      .filter((e) => e.finding.kind === 'hypothesis')
      .map((e) => (e.finding.kind === 'hypothesis' ? e.finding.text : ''));

    for (const entry of reviewable) {
      if (entry.finding.kind === 'relation') {
        decisions.push(
          this.reviewRelation(entry, relations, authorized, context),
        );
      } else {
        decisions.push(
          await this.reviewHypothesis(entry, authorized, seed, peerTexts),
        );
      }
    }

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
          code: d.reasonCode ?? 'EVIDENCE_REJECTED',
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
    context: ReadonlySharedReasoningContext,
  ): {
    findingId: string;
    status: 'Accepted' | 'RevisionRequested' | 'Rejected';
    reason: string;
    field?: string;
    reasonCode?: ReviewReasonCode;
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
        reasonCode: 'INVALID_EVIDENCE',
      };
    }

    // Provenance must reference the matching edge when present.
    for (const p of finding.provenance ?? []) {
      if (p.edgeId) {
        const match = relations.find((r) => r.edgeId === p.edgeId);
        if (!match) {
          return {
            findingId: entry.findingId,
            status: 'Rejected',
            reason: `Provenance edgeId ${p.edgeId} is not authorized`,
            reasonCode: 'INVALID_EVIDENCE',
          };
        }
        if (
          match.sourceId !== finding.subjectId ||
          match.targetId !== finding.objectId ||
          match.type !== finding.predicate
        ) {
          return {
            findingId: entry.findingId,
            status: 'Rejected',
            reason:
              'Provenance edge direction/predicate does not match the claim',
            reasonCode: 'INVALID_EVIDENCE',
          };
        }
      }
      if (
        p.startLine != null &&
        p.endLine != null &&
        p.endLine < p.startLine
      ) {
        return {
          findingId: entry.findingId,
          status: 'RevisionRequested',
          reason: 'Invalid code range: endLine < startLine',
          reasonCode: 'INVALID_EVIDENCE',
        };
      }
      if (p.evidenceId && !context.evidenceRegistry.has(p.evidenceId)) {
        return {
          findingId: entry.findingId,
          status: 'Rejected',
          reason: `Provenance evidenceId ${p.evidenceId} missing from registry`,
          reasonCode: 'INVALID_EVIDENCE',
        };
      }
    }

    return {
      findingId: entry.findingId,
      status: 'Accepted',
      reason: 'Matches authorizedRelations with supporting evidence',
    };
  }

  private async reviewHypothesis(
    entry: LedgerEntry,
    authorized: AuthorizedIds,
    seed: ReadonlySharedReasoningContext['analysisSeed'],
    peerTexts: string[],
  ): Promise<{
    findingId: string;
    status: 'Accepted' | 'RevisionRequested' | 'Rejected';
    reason: string;
    field?: string;
    reasonCode?: ReviewReasonCode;
  }> {
    const finding = entry.finding;
    if (finding.kind !== 'hypothesis') {
      return {
        findingId: entry.findingId,
        status: 'Rejected',
        reason: 'Expected hypothesis finding',
        reasonCode: 'INVALID_EVIDENCE',
      };
    }
    const field = finding.field;

    // Level 1 — deterministic schema / authorization.
    if (!finding.text.trim()) {
      return {
        findingId: entry.findingId,
        status: 'Rejected',
        reason: 'Hypothesis text is empty',
        field,
        reasonCode: 'INVALID_EVIDENCE',
      };
    }

    if (finding.epistemicStatus !== 'hypothesis') {
      return {
        findingId: entry.findingId,
        status: 'Rejected',
        reason: 'Functional statements must remain epistemic hypotheses',
        field,
        reasonCode: 'INVALID_EVIDENCE',
      };
    }

    if (finding.evidenceRefs.length < 1) {
      return {
        findingId: entry.findingId,
        status: 'RevisionRequested',
        reason: 'Hypothesis requires at least one evidenceRef',
        field,
        reasonCode: 'INVALID_EVIDENCE',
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
          field,
          reasonCode: 'INVALID_EVIDENCE',
        };
      }
    }

    for (const p of finding.provenance ?? []) {
      if (
        p.startLine != null &&
        p.endLine != null &&
        p.endLine < p.startLine
      ) {
        return {
          findingId: entry.findingId,
          status: 'RevisionRequested',
          reason: 'Invalid code range: endLine < startLine',
          field,
          reasonCode: 'INVALID_EVIDENCE',
        };
      }
      if (seed?.untrustedSource) {
        const src = seed.untrustedSource;
        if (
          p.startLine != null &&
          src.startLine != null &&
          p.startLine < src.startLine
        ) {
          return {
            findingId: entry.findingId,
            status: 'RevisionRequested',
            reason: 'Provenance startLine is outside the verified excerpt',
            field,
            reasonCode: 'INVALID_EVIDENCE',
          };
        }
        if (
          p.endLine != null &&
          src.endLine != null &&
          p.endLine > src.endLine
        ) {
          return {
            findingId: entry.findingId,
            status: 'RevisionRequested',
            reason: 'Provenance endLine is outside the verified excerpt',
            field,
            reasonCode: 'INVALID_EVIDENCE',
          };
        }
      }
    }

    if (finding.field === 'motivation' && seed?.rationale === null) {
      return {
        findingId: entry.findingId,
        status: 'Rejected',
        reason: 'motivation must be null when observed.rationale is null',
        field,
        reasonCode: 'INVALID_EVIDENCE',
      };
    }

    // Structural language that invents CALLS from IMPORTS.
    const lower = finding.text.toLowerCase();
    const importAsCall =
      (lower.includes('llama') || lower.includes('calls ') || lower.includes('call ')) &&
      (lower.includes('import') || lower.includes('importa'));
    if (importAsCall && finding.field === 'participation') {
      const hasCalls = (seed?.authorizedRelations ?? []).some(
        (r) => r.type === 'CALLS',
      );
      if (!hasCalls) {
        return {
          findingId: entry.findingId,
          status: 'RevisionRequested',
          reason:
            'No confunda IMPORTS con CALLS: no hay aristas CALLS autorizadas para esa afirmación.',
          field,
          reasonCode: 'SEMANTIC_CONTRADICTION',
        };
      }
    }

    // Level 2 — semantic quality vs SemanticFacts (optional LLM after this).
    const excerpt = seed?.untrustedSource?.content ?? null;
    const peers = peerTexts.filter((t) => t !== finding.text);
    const semantic = await this.semantic.review({
      text: finding.text,
      field: finding.field,
      excerpt,
      peerTexts: peers,
      semanticFacts: seed?.semanticFacts ?? null,
    });

    return {
      findingId: entry.findingId,
      status: semantic.status,
      reason: semantic.reason,
      field,
      reasonCode: semantic.reasonCode,
    };
  }
}

export type ReviewDecisionPayload = {
  findingId: string;
  status: 'Accepted' | 'RevisionRequested' | 'Rejected';
  reason: string;
  field?: string;
  reasonCode?: ReviewReasonCode;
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
  // Prefer the active (non-terminal) row when duplicate findingIds exist.
  const byId = new Map<string, { list: 'claims' | 'hypotheses'; index: number }>();
  const register = (
    list: 'claims' | 'hypotheses',
    index: number,
    entry: LedgerEntry,
  ) => {
    const existing = byId.get(entry.findingId);
    if (!existing) {
      byId.set(entry.findingId, { list, index });
      return;
    }
    const prev =
      existing.list === 'claims'
        ? claims[existing.index]
        : hypotheses[existing.index];
    if (
      prev &&
      (prev.status === 'Superseded' || prev.status === 'Rejected') &&
      entry.status !== 'Superseded' &&
      entry.status !== 'Rejected'
    ) {
      byId.set(entry.findingId, { list, index });
    }
  };
  claims.forEach((c, index) => register('claims', index, c));
  hypotheses.forEach((h, index) => register('hypotheses', index, h));

  const nextClaims = [...claims];
  const nextHypos = [...hypotheses];

  for (const decision of decisions) {
    const loc = byId.get(decision.findingId);
    if (!loc) continue;
    const list = loc.list === 'claims' ? nextClaims : nextHypos;
    let entry = list[loc.index]!;
    // Never apply decisions to historical or already-closed rows.
    if (entry.status === 'Superseded' || entry.status === 'Rejected') {
      continue;
    }
    if (entry.status === 'Accepted' && decision.status !== 'Rejected') {
      continue;
    }
    entry = markUnderReview(entry, atVersion, reviewerId);
    const applied = applyReviewDecision(
      entry,
      {
        findingId: entry.findingId,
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
