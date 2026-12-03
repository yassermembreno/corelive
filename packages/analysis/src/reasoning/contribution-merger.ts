import {
  createLedgerEntry,
  entryLogicalId,
  logicalIdFor,
  markRevised,
  markSuperseded,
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
      rebased: boolean;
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
        | 'UNCHANGED_REVISION'
        | 'CONTRADICTION'
        | 'REJECTED_REPLAY'
        | 'MISSING_REVISE_TARGET'
        | 'FIELD_MISMATCH'
        | 'INVALID_REVISE_TARGET'
        | 'ALREADY_REVISED';
    };

function normalizeHypothesisText(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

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
 * Determine whether a stale contribution can be rebased onto the current tip.
 * Compatible = append-only findings that do not collide with keys accepted
 * since basedOnVersion and do not revise findings that changed.
 */
function canRebase(
  contribution: AgentContribution,
  data: SharedReasoningContext['getMutable'] extends () => infer D ? D : never,
): { ok: true } | { ok: false; reason: string } {
  const tip = data.contextVersion;
  if (contribution.basedOnVersion > tip) {
    return {
      ok: false,
      reason: `basedOnVersion ${contribution.basedOnVersion} is ahead of tip ${tip}`,
    };
  }
  if (contribution.basedOnVersion === tip) {
    return { ok: true };
  }

  const activeKeys = new Set<string>();
  const rejectedKeys = new Set<string>();
  const findingById = new Map<string, LedgerEntry>();

  for (const entry of [...data.claims, ...data.hypotheses]) {
    findingById.set(entry.findingId, entry);
    const key = findingDedupeKey(entry.finding);
    if (entry.status === 'Rejected') {
      rejectedKeys.add(key);
      continue;
    }
    activeKeys.add(key);
  }

  for (const finding of contribution.findings) {
    const key = findingDedupeKey(finding);
    if (rejectedKeys.has(key) && !finding.revisesId) {
      return {
        ok: false,
        reason: `Rejected finding cannot reappear without revisesId: ${key.replace(/\0/g, ' ')}`,
      };
    }
    if (finding.revisesId) {
      const prior = findingById.get(finding.revisesId);
      if (!prior) {
        return {
          ok: false,
          reason: `revisesId ${finding.revisesId} no longer exists at tip`,
        };
      }
      const changedSince =
        prior.history.some((h) => h.atVersion > contribution.basedOnVersion) ||
        prior.status === 'Accepted' ||
        prior.status === 'Rejected';
      if (changedSince && prior.status !== 'RevisionRequested') {
        return {
          ok: false,
          reason: `Target finding ${finding.revisesId} changed since version ${contribution.basedOnVersion}`,
        };
      }
    }
  }

  return { ok: true };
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

    const originalBasedOnVersion =
      contribution.originalBasedOnVersion ?? contribution.basedOnVersion;
    let working: AgentContribution = {
      ...contribution,
      originalBasedOnVersion,
    };

    if (working.basedOnVersion !== data.contextVersion) {
      const rebase = canRebase(working, data);
      if (!rebase.ok) {
        return {
          ok: false,
          reason: rebase.reason,
          code: 'VERSION_CONFLICT',
        };
      }
      working = {
        ...working,
        rebasedFromVersion: working.basedOnVersion,
        basedOnVersion: data.contextVersion,
      };
    }

    // Contributions must never carry a replacement for observedFacts.
    if (
      'observedFacts' in (working as object) &&
      (working as { observedFacts?: unknown }).observedFacts !== undefined
    ) {
      return {
        ok: false,
        reason: 'Contributions cannot modify observedFacts',
        code: 'OBSERVED_FACTS_MUTATION',
      };
    }

    const badEvidence = allEvidenceIdsValid(working, data.evidenceRegistry);
    if (badEvidence) {
      return {
        ok: false,
        reason: `Evidence id not in registry: ${badEvidence}`,
        code: 'INVALID_EVIDENCE',
      };
    }

    const existingKeys = new Set<string>();
    const rejectedKeys = new Set<string>();
    for (const entry of [...data.claims, ...data.hypotheses]) {
      const key = findingDedupeKey(entry.finding);
      if (entry.status === 'Rejected') {
        rejectedKeys.add(key);
        continue;
      }
      // RevisionRequested stays blocked from silent re-proposal of same text;
      // only revisesId path may replace it.
      if (entry.status === 'RevisionRequested') {
        existingKeys.add(key);
        continue;
      }
      existingKeys.add(key);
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
    const rebased = working.rebasedFromVersion !== undefined;

    for (const finding of working.findings) {
      const key = findingDedupeKey(finding);

      if (rejectedKeys.has(key) && !finding.revisesId) {
        return {
          ok: false,
          reason: `Rejected finding cannot reappear as accepted via duplicate merge: ${key.replace(/\0/g, ' ')}`,
          code: 'REJECTED_REPLAY',
        };
      }

      if (existingKeys.has(key) && !finding.revisesId) {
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
        for (const peer of working.findings) {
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
        const priorClaimIdx = data.claims.findIndex(
          (c) => c.findingId === finding.revisesId,
        );
        const priorHypoIdx = data.hypotheses.findIndex(
          (h) => h.findingId === finding.revisesId,
        );
        const prior =
          priorClaimIdx >= 0
            ? data.claims[priorClaimIdx]
            : priorHypoIdx >= 0
              ? data.hypotheses[priorHypoIdx]
              : undefined;

        if (!prior) {
          return {
            ok: false,
            reason: `revisesId ${finding.revisesId} does not exist`,
            code: 'MISSING_REVISE_TARGET',
          };
        }

        if (prior.status === 'Superseded' || prior.status === 'Rejected') {
          return {
            ok: false,
            reason: `revisesId ${finding.revisesId} is already ${prior.status}`,
            code: 'ALREADY_REVISED',
          };
        }

        if (prior.status !== 'RevisionRequested') {
          return {
            ok: false,
            reason: `revisesId ${finding.revisesId} is not RevisionRequested (status=${prior.status})`,
            code: 'INVALID_REVISE_TARGET',
          };
        }

        if (
          prior.finding.kind === 'hypothesis' &&
          finding.kind === 'hypothesis' &&
          prior.finding.field !== finding.field
        ) {
          return {
            ok: false,
            reason: `Revision field mismatch: prior=${prior.finding.field} next=${finding.field}`,
            code: 'FIELD_MISMATCH',
          };
        }

        if (
          prior.finding.kind === 'hypothesis' &&
          finding.kind === 'hypothesis' &&
          normalizeHypothesisText(prior.finding.text) ===
            normalizeHypothesisText(finding.text)
        ) {
          return {
            ok: false,
            reason: `Unchanged revision text for ${finding.revisesId}`,
            code: 'UNCHANGED_REVISION',
          };
        }

        const occupiedIds = new Set(
          [...data.claims, ...data.hypotheses, ...newClaimEntries, ...newHypoEntries].map(
            (e) => e.findingId,
          ),
        );

        const superseded = markSuperseded(
          prior,
          data.contextVersion,
          working.specialistId,
          finding.id,
        );
        if (priorClaimIdx >= 0) {
          data.claims[priorClaimIdx] = superseded;
        } else if (priorHypoIdx >= 0) {
          data.hypotheses[priorHypoIdx] = superseded;
        }
        entry = markRevised(
          prior,
          finding,
          working.contributionId,
          working.specialistId,
          data.contextVersion,
          occupiedIds,
        );
      } else {
        const logicalId = logicalIdFor(working.specialistId, finding);
        const activeSameLogical = [
          ...data.claims,
          ...data.hypotheses,
          ...newClaimEntries,
          ...newHypoEntries,
        ].some(
          (e) =>
            entryLogicalId(e) === logicalId &&
            e.status !== 'Superseded' &&
            e.status !== 'Rejected',
        );
        if (activeSameLogical) {
          return {
            ok: false,
            reason: `Active finding already exists for logicalId ${logicalId}`,
            code: 'DUPLICATE',
          };
        }
        entry = createLedgerEntry({
          finding,
          specialistId: working.specialistId,
          contributionId: working.contributionId,
          atVersion: data.contextVersion,
          logicalId,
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

    const stamped: AgentContribution = {
      ...working,
      mergedAtVersion: data.contextVersion + 1,
    };

    // Do not bump the blackboard when a revision merge accepts nothing while
    // the specialist still has RevisionRequested targets (avoids empty version churn).
    const revisesTargets = working.findings
      .map((f) => f.revisesId)
      .filter((id): id is string => Boolean(id));
    const specialistStillPendingRevision = [
      ...data.claims,
      ...data.hypotheses,
    ].some(
      (e) =>
        e.status === 'RevisionRequested' &&
        e.specialistId === working.specialistId,
    );
    const stillNeedsRevision =
      acceptedFindingIds.length === 0 &&
      specialistStillPendingRevision &&
      (revisesTargets.length > 0 || working.findings.length === 0);

    if (stillNeedsRevision && newClaimEntries.length === 0 && newHypoEntries.length === 0) {
      data.openQuestions.push(...stamped.openQuestions);
      data.contributions.push({
        ...stamped,
        mergedAtVersion: data.contextVersion,
      });
      // Execution budget is owned by ExecutionBudgetTracker / supervisor —
      // merger never mutates modelCallsUsed / estimatedTokensUsed.
      return {
        ok: true,
        contextVersion: data.contextVersion,
        acceptedFindingIds,
        rejectedReasons,
        rebased,
      };
    }

    data.claims.push(...newClaimEntries);
    data.hypotheses.push(...newHypoEntries);
    data.openQuestions.push(...stamped.openQuestions);
    data.contributions.push(stamped);

    const newVersion = context.bumpVersion();
    return {
      ok: true,
      contextVersion: newVersion,
      acceptedFindingIds,
      rejectedReasons,
      rebased,
    };
  }
}