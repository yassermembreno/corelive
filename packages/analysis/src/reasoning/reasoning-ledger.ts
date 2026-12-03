import type {
  ClaimReviewStatus,
  HypothesisFinding,
  LedgerEntry,
  ProposedFinding,
} from './types.js';

export type ReviewDecision = {
  findingId: string;
  nextStatus: 'Accepted' | 'RevisionRequested' | 'Rejected';
  reason: string;
  reviewerId: string;
  atVersion: number;
};

export type LedgerOptions = {
  maxReviewRounds: number;
};

const DEFAULT_OPTIONS: LedgerOptions = { maxReviewRounds: 2 };

const VERSION_SUFFIX = /^(.*)#(\d+)$/;

/** Stable logical identity for a finding (field/slot), independent of version. */
export function logicalIdFor(
  specialistId: string,
  finding: ProposedFinding,
): string {
  if (finding.kind === 'hypothesis') {
    const field = finding.field ?? 'open';
    if (field === 'consequence') {
      // Preserve slot index when present: impact-consequence-0
      const base = finding.id.replace(/#\d+$/, '');
      if (base.startsWith(`${specialistId}-consequence`)) return base;
      return `${specialistId}-consequence`;
    }
    return `${specialistId}-${field}`;
  }
  // Relations: strip version suffix from id
  const base = finding.id.replace(/#\d+$/, '').replace(/-rev$/, '');
  return base;
}

/** Parse `logical#n` version ids. Bare ids are treated as version 1. */
export function parseVersionedFindingId(id: string): {
  logicalId: string;
  version: number;
} {
  const m = VERSION_SUFFIX.exec(id);
  if (m) {
    return { logicalId: m[1]!, version: Number(m[2]) };
  }
  return { logicalId: id, version: 1 };
}

/** Next unique version id for a logical identity. */
export function nextVersionedFindingId(
  logicalId: string,
  priorFindingId?: string,
): string {
  if (priorFindingId) {
    const parsed = parseVersionedFindingId(priorFindingId);
    const base =
      parsed.logicalId === logicalId ? parsed.logicalId : logicalId;
    return `${base}#${parsed.version + 1}`;
  }
  return `${logicalId}#1`;
}

/** True when entry is still competing as the active head for its logicalId. */
export function isActiveLedgerStatus(status: ClaimReviewStatus): boolean {
  return (
    status !== 'Superseded' &&
    status !== 'Rejected' &&
    status !== 'Accepted'
  );
}

/** Resolve logicalId with fallback for fixtures that omit it. */
export function entryLogicalId(entry: LedgerEntry): string {
  return entry.logicalId ?? logicalIdFor(entry.specialistId, entry.finding);
}

function emptyHistory(
  status: ClaimReviewStatus,
  atVersion: number,
  reason?: string,
  reviewerId?: string,
): LedgerEntry['history'] {
  return [{ status, atVersion, reason, reviewerId }];
}

export function createLedgerEntry(input: {
  finding: ProposedFinding;
  specialistId: string;
  contributionId: string;
  atVersion: number;
  revisionOf?: string;
  logicalId?: string;
}): LedgerEntry {
  const logicalId =
    input.logicalId ?? logicalIdFor(input.specialistId, input.finding);
  return {
    findingId: input.finding.id,
    logicalId,
    finding: input.finding,
    status: 'Proposed',
    specialistId: input.specialistId,
    contributionId: input.contributionId,
    history: emptyHistory('Proposed', input.atVersion),
    reviewRounds: 0,
    revisionOf: input.revisionOf ?? input.finding.revisesId,
  };
}

/**
 * Append a review decision. Prior statuses stay in history.
 * A specialist cannot accept its own hypothesis.
 */
export function applyReviewDecision(
  entry: LedgerEntry,
  decision: ReviewDecision,
  options: LedgerOptions = DEFAULT_OPTIONS,
):
  | { ok: true; entry: LedgerEntry }
  | { ok: false; reason: string } {
  if (entry.findingId !== decision.findingId) {
    return { ok: false, reason: 'findingId mismatch' };
  }

  if (
    decision.nextStatus === 'Accepted' &&
    decision.reviewerId === entry.specialistId
  ) {
    return {
      ok: false,
      reason: 'A specialist cannot accept its own findings',
    };
  }

  if (
    entry.status !== 'Proposed' &&
    entry.status !== 'UnderReview' &&
    entry.status !== 'Revised'
  ) {
    return {
      ok: false,
      reason: `Cannot review claim in status ${entry.status}`,
    };
  }

  const reviewRounds =
    decision.nextStatus === 'RevisionRequested'
      ? entry.reviewRounds + 1
      : entry.reviewRounds;

  if (
    decision.nextStatus === 'RevisionRequested' &&
    reviewRounds > options.maxReviewRounds
  ) {
    const rejected: LedgerEntry = {
      ...entry,
      status: 'Rejected',
      reviewRounds,
      reviewFeedback: decision.reason,
      history: [
        ...entry.history,
        {
          status: 'Rejected',
          atVersion: decision.atVersion,
          reason: `Review rounds exhausted (${options.maxReviewRounds}): ${decision.reason}`,
          reviewerId: decision.reviewerId,
        },
      ],
    };
    return { ok: true, entry: rejected };
  }

  const next: LedgerEntry = {
    ...entry,
    status: decision.nextStatus,
    reviewRounds,
    reviewFeedback: decision.reason,
    history: [
      ...entry.history,
      {
        status: decision.nextStatus,
        atVersion: decision.atVersion,
        reason: decision.reason,
        reviewerId: decision.reviewerId,
      },
    ],
  };
  return { ok: true, entry: next };
}

/** Mark a Proposed claim as UnderReview before a reviewer acts. */
export function markUnderReview(
  entry: LedgerEntry,
  atVersion: number,
  reviewerId: string,
): LedgerEntry {
  if (entry.status !== 'Proposed' && entry.status !== 'Revised') {
    return entry;
  }
  return {
    ...entry,
    status: 'UnderReview',
    history: [
      ...entry.history,
      {
        status: 'UnderReview',
        atVersion,
        reviewerId,
      },
    ],
  };
}

/**
 * Mark the prior RevisionRequested row as Superseded (append-only history).
 * entriesNeedingRevision must not see superseded rows.
 */
export function markSuperseded(
  prior: LedgerEntry,
  atVersion: number,
  specialistId: string,
  revisedFindingId: string,
): LedgerEntry {
  return {
    ...prior,
    status: 'Superseded',
    history: [
      ...prior.history,
      {
        status: 'Superseded',
        atVersion,
        reason: `Superseded by revision ${revisedFindingId}`,
        reviewerId: specialistId,
      },
    ],
  };
}

/** Apply a revision contribution that references a prior finding. */
export function markRevised(
  prior: LedgerEntry,
  revisedFinding: ProposedFinding,
  contributionId: string,
  specialistId: string,
  atVersion: number,
  occupiedIds?: ReadonlySet<string>,
): LedgerEntry {
  const logicalId = entryLogicalId(prior);
  // Prefer caller id when unique; otherwise mint the next version id.
  let findingId = revisedFinding.id;
  const taken = (id: string) =>
    id === prior.findingId || Boolean(occupiedIds?.has(id));
  if (taken(findingId)) {
    findingId = nextVersionedFindingId(logicalId, prior.findingId);
    while (taken(findingId)) {
      findingId = nextVersionedFindingId(logicalId, findingId);
    }
  }
  const finding: ProposedFinding =
    findingId === revisedFinding.id
      ? revisedFinding
      : { ...revisedFinding, id: findingId };

  return {
    findingId,
    logicalId,
    finding,
    status: 'Revised',
    specialistId,
    contributionId,
    history: [
      ...prior.history,
      {
        status: 'Revised',
        atVersion,
        reason: `Revision of ${prior.findingId}`,
        reviewerId: specialistId,
      },
    ],
    reviewRounds: prior.reviewRounds,
    revisionOf: prior.findingId,
    reviewFeedback: prior.reviewFeedback,
  };
}

export function publishableEntries(
  entries: readonly LedgerEntry[],
): LedgerEntry[] {
  return entries.filter((e) => e.status === 'Accepted');
}

export function entriesNeedingRevision(
  entries: readonly LedgerEntry[],
  maxReviewRounds: number,
): LedgerEntry[] {
  return entries.filter(
    (e) =>
      e.status === 'RevisionRequested' &&
      e.reviewRounds <= maxReviewRounds,
  );
}

/**
 * Close a finding as Rejected from any non-terminal status (including
 * RevisionRequested). Used for participation-null close and failed revises.
 */
export function rejectLedgerEntry(
  entry: LedgerEntry,
  input: { reason: string; reviewerId: string; atVersion: number },
): LedgerEntry {
  if (
    entry.status === 'Rejected' ||
    entry.status === 'Superseded' ||
    entry.status === 'Accepted'
  ) {
    return entry;
  }
  return {
    ...entry,
    status: 'Rejected',
    reviewFeedback: input.reason,
    history: [
      ...entry.history,
      {
        status: 'Rejected',
        atVersion: input.atVersion,
        reason: input.reason,
        reviewerId: input.reviewerId,
      },
    ],
  };
}

/** True when reviewer feedback asks to clear participation via null. */
export function isParticipationNullFeedback(feedback: string | undefined): boolean {
  if (!feedback) return false;
  const lower = feedback.toLowerCase();
  if (lower.includes('use null') || lower.includes('use null si')) return true;
  if (
    lower.includes('null') &&
    (lower.includes('participat') ||
      lower.includes('no aporta') ||
      lower.includes('no existe evidencia') ||
      lower.includes('si no hay evidencia'))
  ) {
    return true;
  }
  // Quality reviewer often rejects weak participation without the word "null".
  return (
    lower.includes('participat') &&
    (lower.includes('no aporta') || lower.includes('si no hay evidencia'))
  );
}

/** Field priority for scheduling a single revise per wave (lower = sooner). */
export function reviseFieldPriority(field: string | undefined): number {
  switch (field) {
    case 'behavior':
      return 0;
    case 'responsibility':
      return 1;
    case 'consequence':
      return 2;
    case 'motivation':
      return 3;
    case 'participation':
      return 4;
    default:
      return 5;
  }
}
