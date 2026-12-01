import type {
  Hypothesis,
  InferredBlock,
  Limitation,
  RelationClaim,
} from '../contracts/analysis-report.js';
import {
  validateInferred,
  type AuthorizedIds,
  type AuthorizedRelation,
} from '../specialist/output-validator.js';
import { publishableEntries } from './reasoning-ledger.js';
import type { SharedReasoningContext } from './shared-reasoning-context.js';
import type {
  HypothesisFinding,
  LedgerEntry,
  RelationFinding,
} from './types.js';
import { relationFindingToClaim } from './types.js';

export type ReasoningAuditSummary = {
  executionId: string;
  contextVersion: number;
  finishReason?: string;
  acceptedClaims: number;
  acceptedHypotheses: number;
  rejectedFindings: number;
  revisionRequested: number;
  modelCalls: number;
  estimatedTokens: number;
};

export type AdaptReportResult = {
  inferred: InferredBlock | null;
  limitations: Limitation[];
  ledgerSummary: ReasoningAuditSummary;
};

function toHypothesis(finding: HypothesisFinding): Hypothesis {
  return {
    kind: 'hypothesis',
    text: finding.text,
    evidenceRefs: finding.evidenceRefs,
  };
}

function pickField(
  entries: LedgerEntry[],
  field: HypothesisFinding['field'],
): Hypothesis | null {
  const match = entries.find(
    (e) =>
      e.finding.kind === 'hypothesis' &&
      e.finding.field === field &&
      e.status === 'Accepted',
  );
  if (!match || match.finding.kind !== 'hypothesis') return null;
  return toHypothesis(match.finding);
}

/**
 * Map accepted ledger findings onto AnalysisReport.inferred without
 * forcing incompatible data into report fields.
 */
export function adaptContextToInferred(
  context: SharedReasoningContext,
  options: {
    rationale: string | null;
    authorizedIds: AuthorizedIds;
    authorizedRelations: AuthorizedRelation[];
  },
): AdaptReportResult {
  const view = context.view();
  const limitations: Limitation[] = [];
  const acceptedClaims = publishableEntries(view.claims);
  const acceptedHypos = publishableEntries(view.hypotheses);

  const claims: RelationClaim[] = [];
  for (const entry of acceptedClaims) {
    if (entry.finding.kind !== 'relation') continue;
    claims.push(relationFindingToClaim(entry.finding as RelationFinding));
  }

  const consequences: Hypothesis[] = [];
  for (const entry of acceptedHypos) {
    if (entry.finding.kind !== 'hypothesis') continue;
    if (entry.finding.field === 'consequence') {
      consequences.push(toHypothesis(entry.finding));
    }
  }

  const draft: InferredBlock = {
    claims,
    responsibility: pickField(acceptedHypos, 'responsibility'),
    participation: pickField(acceptedHypos, 'participation'),
    behavior: pickField(acceptedHypos, 'behavior'),
    motivation:
      options.rationale === null
        ? null
        : pickField(acceptedHypos, 'motivation'),
    consequences,
  };

  const hasContent =
    draft.claims.length > 0 ||
    draft.responsibility !== null ||
    draft.participation !== null ||
    draft.behavior !== null ||
    draft.motivation !== null ||
    draft.consequences.length > 0;

  let inferred: InferredBlock | null = null;
  if (hasContent) {
    const validated = validateInferred(draft, options.authorizedIds, {
      rationale: options.rationale,
      authorizedRelations: options.authorizedRelations,
    });
    if (validated.ok) {
      inferred = validated.value;
    } else {
      limitations.push({
        code: 'INFERENCE_ADAPT_INVALID',
        message: validated.reason,
      });
      // Drop incompatible narrative; keep claims if they alone validate.
      const claimsOnly: InferredBlock = {
        claims: draft.claims,
        responsibility: null,
        participation: null,
        behavior: null,
        motivation: null,
        consequences: [],
      };
      if (draft.claims.length > 0) {
        const retry = validateInferred(claimsOnly, options.authorizedIds, {
          rationale: options.rationale,
          authorizedRelations: options.authorizedRelations,
        });
        if (retry.ok) {
          inferred = retry.value;
          limitations.push({
            code: 'INFERENCE_PARTIAL_ADAPT',
            message:
              'Some hypotheses could not be represented in AnalysisReport; kept validated claims only',
          });
        }
      }
    }
  }

  const rejected = [...view.claims, ...view.hypotheses].filter(
    (e) => e.status === 'Rejected',
  ).length;
  const revisionRequested = [...view.claims, ...view.hypotheses].filter(
    (e) => e.status === 'RevisionRequested',
  ).length;

  // Findings that could not map into the report stay internal.
  const unmapped = acceptedHypos.filter((e) => {
    if (e.finding.kind !== 'hypothesis') return false;
    const f = e.finding.field;
    return (
      f !== 'responsibility' &&
      f !== 'participation' &&
      f !== 'behavior' &&
      f !== 'motivation' &&
      f !== 'consequence'
    );
  });
  if (unmapped.length > 0) {
    limitations.push({
      code: 'INTERNAL_FINDINGS_OMITTED',
      message: `${unmapped.length} accepted finding(s) retained in ledger only`,
    });
  }

  return {
    inferred,
    limitations,
    ledgerSummary: {
      executionId: view.executionId,
      contextVersion: view.contextVersion,
      finishReason: view.executionState.finishReason,
      acceptedClaims: acceptedClaims.length,
      acceptedHypotheses: acceptedHypos.length,
      rejectedFindings: rejected,
      revisionRequested,
      modelCalls: view.executionState.budget.modelCallsUsed,
      estimatedTokens: view.executionState.budget.estimatedTokensUsed,
    },
  };
}
