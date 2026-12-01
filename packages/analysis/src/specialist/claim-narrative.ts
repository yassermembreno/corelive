import type {
  InferredBlock,
  RelationClaim,
} from '../contracts/analysis-report.js';

function displayName(
  nodeId: string,
  nameById: ReadonlyMap<string, string>,
): string {
  return nameById.get(nodeId) ?? nodeId;
}

function claimLine(
  claim: RelationClaim,
  nameById: ReadonlyMap<string, string>,
): string {
  return `${displayName(claim.subjectId, nameById)} ${claim.predicate} ${displayName(claim.objectId, nameById)}`;
}

/**
 * After claims pass graph validation, replace relational prose with
 * deterministic text derived from those claims. Prevents LLM free-text
 * (participation/behavior) from contradicting verified direction/type.
 *
 * When claims.length === 0, returns the block unchanged (non-relational path).
 */
export function applyClaimDerivedNarrative(
  inferred: InferredBlock,
  nameById: ReadonlyMap<string, string>,
): InferredBlock {
  if (inferred.claims.length === 0) {
    return inferred;
  }

  const lines = inferred.claims.map((c) => claimLine(c, nameById));
  const evidenceRefs = [
    ...new Set(inferred.claims.flatMap((c) => c.evidenceRefs)),
  ].sort();

  return {
    ...inferred,
    participation: {
      kind: 'hypothesis',
      text: lines.join('; '),
      evidenceRefs,
    },
    behavior: null,
  };
}
