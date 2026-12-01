import {
  createLedgerEntry,
  markRevised,
} from './reasoning-ledger.js';
import type { SharedReasoningContext } from './shared-reasoning-context.js';
import type {
  AgentContribution,
  HypothesisFinding,
  LedgerEntry,
  ProposedFinding,
  RelationFinding,
} from './types.js';

export type MergeResult =
  | {
      ok: true;
      contextVersion: number;
      acceptedFindingIds: string[];
      rejectedReasons: string[];
    }
  | {
      ok: false;
      reason: string;
      code:
        | 'VERSION_CONFLICT'
        | 'SNAPSHOT_MISMATCH'
        | 'OBSERVED_FACTS_MUTATION'
        | 'INVALID_EVIDENCE'
        | 'DUPLICATE'
        | 'CONTRADICTION';
    };

function relationKey(f: RelationFinding): string {
  return `${f.subjectId}\0${f.predicate}\0${f.objectId}`;
}

function hypothesisKey(f: HypothesisFinding): string {
  return `${f.field ?? 'open'}\0${f.text}`;
}

function findingDedupeKey(f: ProposedFinding): string {
  return f.kind === 'relation' ? relationKey(f) : hypothesisKey(f);
}

function isContradiction(
  a: RelationFinding,
  b: RelationFinding,
): boolean {
  // Same endpoints, opposite direction, same predicate → contradiction.
  return (
    a.predicate === b.predicate &&
    a.subjectId === b.objectId &&
    a.objectId === b.subjectId
  );
}

function allEvidenceIdsValid(
  contribution: AgentContribution,
  registry: Map<string, { id: string }>,
): string | null {
  const check = (id: string) => {
    if (!registry.has(id)) {
      return id;
    }
    return null;
  };

  for (const finding of contribution.findings) {
    for (const ref of finding.evidenceRefs) {
      const bad = check(ref);
      if (bad) return bad;
    }
    for (const p of finding.provenance ?? []) {
      if (p.evidenceId) {
        const bad = check(p.evidenceId);
        if (bad) return bad;
      }
      if (p.edgeId) {
        const bad = check(p.edgeId);
        if (bad) return bad;
      }
    }
  }
  for (const ref of contribution.evidenceRefs) {
    if (ref.evidenceId) {
      const bad = check(ref.evidenceId);
      if (bad) return bad;
    }
    if (ref.edgeId) {
      const bad = check(ref.edgeId);
      if (bad) return bad;
    }
  }
  return null;
}

/**
 * Serializes contribution integration. Specialists never call this directly
 * with a mutable context — the supervisor owns the merge queue.
 */
export class ContributionMerger {
  private queue: Promise<void> = Promise.resolve();

  async merge(
    context: SharedReasoningContext,
    contribution: AgentContribution,
  ): Promise<MergeResult> {
    let result!: MergeResult;
    this.queue = this.queue.then(() => {
      result = this.mergeSync(context, contribution);
    });
    await this.queue;
    return result;
  }

  mergeSync(
    context: SharedReasoningContext,
    contribution: AgentContribution,
  ): MergeResult {
    const data = context.getMutable();

    if (contribution.snapshotId !== data.snapshotId) {
      return {
        ok: false,
        reason: `Contribution snapshot ${contribution.snapshotId} does not match context ${data.snapshotId}`,
        code: 'SNAPSHOT_MISMATCH',
      };
    }

    if (contribution.basedOnVersion !== data.contextVersion) {
      return {
        ok: false,
        reason: `basedOnVersion ${contribution.basedOnVersion} != contextVersion ${data.contextVersion}`,
        code: 'VERSION_CONFLICT',
      };
    }

    // Contributions must never carry a replacement for observedFacts.
    if (
      'observedFacts' in (contribution as object) &&
      (contribution as { observedFacts?: unknown }).observedFacts !== undefined
    ) {
      return {
        ok: false,
        reason: 'Contributions cannot modify observedFacts',
        code: 'OBSERVED_FACTS_MUTATION',
      };
    }

    const badEvidence = allEvidenceIdsValid(
      contribution,
      data.evidenceRegistry,
    );
    if (badEvidence) {
      return {
        ok: false,
        reason: `Evidence id not in registry: ${badEvidence}`,
        code: 'INVALID_EVIDENCE',
      };
    }

    const existingKeys = new Set<string>();
    for (const entry of [...data.claims, ...data.hypotheses]) {
      if (
        entry.status === 'Rejected' ||
        entry.status === 'RevisionRequested'
      ) {
        continue;
      }
      existingKeys.add(findingDedupeKey(entry.finding));
    }

    const existingRelations = data.claims
      .filter(
        (e) =>
          e.status !== 'Rejected' &&
          e.finding.kind === 'relation',
      )
      .map((e) => e.finding as RelationFinding);

    const acceptedFindingIds: string[] = [];
    const rejectedReasons: string[] = [];
    const newClaimEntries: LedgerEntry[] = [];
    const newHypoEntries: LedgerEntry[] = [];

    for (const finding of contribution.findings) {
      const key = findingDedupeKey(finding);
      if (existingKeys.has(key)) {
        rejectedReasons.push(`Duplicate finding: ${key.replace(/\0/g, ' ')}`);
        continue;
      }

      if (finding.kind === 'relation') {
        for (const other of existingRelations) {
          if (isContradiction(finding, other)) {
            return {
              ok: false,
              reason: `Contradiction: ${finding.subjectId} ${finding.predicate} ${finding.objectId} vs ${other.subjectId} ${other.predicate} ${other.objectId}`,
              code: 'CONTRADICTION',
            };
          }
        }
        // Also check against findings in this contribution.
        for (const peer of contribution.findings) {
          if (
            peer.kind === 'relation' &&
            peer.id !== finding.id &&
            isContradiction(finding, peer)
          ) {
            return {
              ok: false,
              reason: `Contradiction within contribution: ${finding.id} vs ${peer.id}`,
              code: 'CONTRADICTION',
            };
          }
        }
      }

      let entry: LedgerEntry;
      if (finding.revisesId) {
        const prior =
          data.claims.find((c) => c.findingId === finding.revisesId) ??
          data.hypotheses.find((h) => h.findingId === finding.revisesId);
        if (prior) {
          entry = markRevised(
            prior,
            finding,
            contribution.contributionId,
            contribution.specialistId,
            data.contextVersion,
          );
          // Prior stays in ledger with history; replace slot with revised entry.
          if (prior.finding.kind === 'relation') {
            const idx = data.claims.findIndex(
              (c) => c.findingId === prior.findingId,
            );
            if (idx >= 0) {
              // Keep prior as Rejected-for-audit? Spec: keep history, do not overwrite.
              // We append revised as new and leave prior with its RevisionRequested status.
            }
          }
        } else {
          entry = createLedgerEntry({
            finding,
            specialistId: contribution.specialistId,
            contributionId: contribution.contributionId,
            atVersion: data.contextVersion,
            revisionOf: finding.revisesId,
          });
        }
      } else {
        entry = createLedgerEntry({
          finding,
          specialistId: contribution.specialistId,
          contributionId: contribution.contributionId,
          atVersion: data.contextVersion,
        });
      }

      existingKeys.add(key);
      if (finding.kind === 'relation') {
        existingRelations.push(finding);
        newClaimEntries.push(entry);
      } else {
        newHypoEntries.push(entry);
      }
      acceptedFindingIds.push(finding.id);
    }

    data.claims.push(...newClaimEntries);
    data.hypotheses.push(...newHypoEntries);
    data.openQuestions.push(...contribution.openQuestions);
    data.contributions.push(contribution);
    data.executionState.budget.modelCallsUsed +=
      contribution.execution.modelCalls;
    data.executionState.budget.estimatedTokensUsed +=
      contribution.execution.estimatedTokens;

    const newVersion = context.bumpVersion();
    return {
      ok: true,
      contextVersion: newVersion,
      acceptedFindingIds,
      rejectedReasons,
    };
  }
}
