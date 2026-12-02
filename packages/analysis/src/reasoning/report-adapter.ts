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
import type { SemanticFacts } from '../tools/semantic-facts-extractor.js';
import { countStructuralAnchors } from './specialists/hypothesis-quality.js';
import { publishableEntries } from './reasoning-ledger.js';
import type { SharedReasoningContext } from './shared-reasoning-context.js';
import type {
  HypothesisFinding,
  LedgerEntry,
  RelationFinding,
} from './types.js';
import { relationFindingToClaim } from './types.js';

function normalizeCoverageSnippet(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

function branchConditionCovered(combined: string, conditionText: string): boolean {
  const cond = normalizeCoverageSnippet(conditionText);
  if (cond.length >= 4 && combined.includes(cond)) return true;
  if (
    /typeof/.test(cond) &&
    /typeof/.test(combined) &&
    (cond.includes('function')
      ? /function|funci[oó]n/.test(combined)
      : cond.includes('number')
        ? /number|n[uú]mero/.test(combined)
        : cond.includes('string')
          ? /string|cadena/.test(combined)
          : cond.includes('true')
            ? /\btrue\b/.test(combined)
            : false)
  ) {
    return true;
  }
  return cond.includes('true') && /\btrue\b/.test(combined);
}

/**
 * List observable AST anchors from facts that do not overlap accepted text.
 * Used only for limitation messages — never invents hypothesis content.
 */
export function listUncoveredSemanticAnchors(
  acceptedHypothesisTexts: readonly string[],
  facts: SemanticFacts,
): string[] {
  const combined = acceptedHypothesisTexts.join('\n').toLowerCase();
  const missing: string[] = [];

  for (const b of facts.branches) {
    if (b.kind !== 'if' && b.kind !== 'switch' && b.kind !== 'ternary') continue;
    if (!b.conditionText) continue;
    if (!branchConditionCovered(combined, b.conditionText)) {
      missing.push(`rama: ${normalizeCoverageSnippet(b.conditionText).slice(0, 60)}`);
    }
  }

  for (const r of facts.returns) {
    if (r.kind === 'external_call' && r.callee) {
      const callee = normalizeCoverageSnippet(r.callee);
      if (callee.length >= 3 && !combined.includes(callee)) {
        missing.push(`retorno: ${callee}`);
      }
      continue;
    }
    const rt = normalizeCoverageSnippet(r.text);
    if (r.kind === 'identifier') continue;
    if (rt.length >= 6 && !combined.includes(rt.slice(0, Math.min(rt.length, 40)))) {
      missing.push(`retorno: ${rt.slice(0, 40)}`);
    }
  }

  for (const t of facts.transformations) {
    const expr = normalizeCoverageSnippet(t.expressionText);
    const covered =
      (expr.length >= 4 &&
        combined.includes(expr.slice(0, Math.min(expr.length, 40)))) ||
      (/split/.test(expr) && /split|coma|comma/.test(combined)) ||
      (/trim/.test(expr) && /trim/.test(combined));
    if (!covered && expr.length >= 4) {
      missing.push(`transform: ${expr.slice(0, 40)}`);
    }
  }

  for (const c of facts.calls) {
    const callee = normalizeCoverageSnippet(c.callee);
    if (callee.length >= 3 && !combined.includes(callee)) {
      missing.push(`call: ${callee}`);
    }
  }

  // De-dupe while preserving order.
  return [...new Set(missing)];
}

/**
 * When semanticFacts expose observable branches/returns, require the accepted
 * hypothesis set to cover branch conditions — not only a single external call.
 * Never invent text.
 */
export function assessSemanticCoverage(
  acceptedHypothesisTexts: readonly string[],
  facts: SemanticFacts | null | undefined,
): Limitation | null {
  if (!facts) return null;
  const branchFacts = facts.branches.filter(
    (b) => b.kind === 'if' || b.kind === 'switch' || b.kind === 'ternary',
  );
  const branchCount = branchFacts.length;
  const hasAnchors =
    branchCount > 0 ||
    facts.returns.length > 0 ||
    facts.calls.length > 0 ||
    facts.transformations.length > 0;
  if (!hasAnchors) return null;

  if (acceptedHypothesisTexts.length === 0) {
    return {
      code: 'INSUFFICIENT_COVERAGE',
      message:
        'Cobertura insuficiente del comportamiento observable: no se publicaron hipótesis verificadas tras las revisiones permitidas.',
    };
  }

  const combined = acceptedHypothesisTexts.join('\n').toLowerCase();
  const hits = countStructuralAnchors(combined, facts);

  let branchOverlaps = 0;
  for (const b of branchFacts) {
    if (!b.conditionText) continue;
    if (branchConditionCovered(combined, b.conditionText)) {
      branchOverlaps += 1;
    }
  }

  // Multi-branch symbols must mention branch conditions; a lone external-call
  // mention is not enough coverage of the observable behavior.
  const requiredHits = branchCount >= 2 ? Math.min(3, branchCount) : 1;
  const requiredBranches = branchCount >= 4 ? 2 : branchCount >= 2 ? 1 : 0;
  if (hits < requiredHits || branchOverlaps < requiredBranches) {
    const uncovered = listUncoveredSemanticAnchors(
      acceptedHypothesisTexts,
      facts,
    );
    const detail =
      uncovered.length > 0
        ? ` Anclas AST no cubiertas: ${uncovered.slice(0, 6).join('; ')}.`
        : '';
    return {
      code: 'INSUFFICIENT_COVERAGE',
      message:
        'Cobertura insuficiente del comportamiento observable: las hipótesis aceptadas no anclan las ramas, retornos o transformaciones disponibles en la evidencia estructural.' +
        detail,
    };
  }
  return null;
}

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

  const acceptedTexts = acceptedHypos
    .filter((e) => e.finding.kind === 'hypothesis')
    .map((e) => (e.finding.kind === 'hypothesis' ? e.finding.text : ''));
  const coverageGap = assessSemanticCoverage(
    acceptedTexts,
    view.analysisSeed?.semanticFacts ?? null,
  );
  if (coverageGap) {
    limitations.push(coverageGap);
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
