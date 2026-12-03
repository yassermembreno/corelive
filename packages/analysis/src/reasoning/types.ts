import type {
  Limitation,
  RelationClaim,
} from '../contracts/analysis-report.js';
import type { SemanticFacts } from '../tools/semantic-facts-extractor.js';

export type RelationPredicate =
  | 'CALLS'
  | 'IMPORTS'
  | 'REFERENCES'
  | 'CONTAINS';

export type EpistemicStatus = 'fact' | 'derived' | 'hypothesis';

export type ClaimReviewStatus =
  | 'Proposed'
  | 'UnderReview'
  | 'Accepted'
  | 'RevisionRequested'
  | 'Revised'
  | 'Rejected'
  | 'Superseded';

export type EvidenceRef = {
  evidenceId?: string;
  edgeId?: string;
  filePath?: string;
  startLine?: number;
  endLine?: number;
};

export type RelationFinding = {
  kind: 'relation';
  id: string;
  subjectId: string;
  predicate: RelationPredicate;
  objectId: string;
  evidenceRefs: string[];
  provenance?: EvidenceRef[];
  epistemicStatus: EpistemicStatus;
  /** Prior claim id when this is a revision. */
  revisesId?: string;
};

export type HypothesisFinding = {
  kind: 'hypothesis';
  id: string;
  /** Maps to AnalysisReport inferred narrative fields when adaptable. */
  field?:
    | 'responsibility'
    | 'participation'
    | 'behavior'
    | 'motivation'
    | 'consequence';
  text: string;
  evidenceRefs: string[];
  provenance?: EvidenceRef[];
  epistemicStatus: 'hypothesis';
  revisesId?: string;
};

export type ProposedFinding = RelationFinding | HypothesisFinding;

export type OpenQuestion = {
  id: string;
  text: string;
  relatedFindingIds: string[];
  sourceSpecialistId: string;
};

export type ContributionExecutionMeta = {
  status: 'ok' | 'invalid' | 'timeout' | 'skipped' | 'error';
  latencyMs: number;
  modelCalls: number;
  estimatedTokens: number;
  message?: string;
};

export type AgentContribution = {
  contributionId: string;
  specialistId: string;
  snapshotId: string;
  basedOnVersion: number;
  /** Version originally read by the specialist before any rebase. */
  originalBasedOnVersion?: number;
  /** Version the contribution was rebased from when merging onto a newer tip. */
  rebasedFromVersion?: number;
  /** Version assigned at successful merge time. */
  mergedAtVersion?: number;
  findings: ProposedFinding[];
  evidenceRefs: EvidenceRef[];
  openQuestions: OpenQuestion[];
  limitations: Limitation[];
  execution: ContributionExecutionMeta;
};

export type LedgerEntry = {
  findingId: string;
  /**
   * Stable identity across revisions (e.g. `code-behavior`).
   * Distinct from findingId, which is unique per version (`code-behavior#1`).
   * Optional on legacy fixtures; production paths always set it via createLedgerEntry.
   */
  logicalId?: string;
  finding: ProposedFinding;
  status: ClaimReviewStatus;
  specialistId: string;
  contributionId: string;
  /** Prior statuses kept for audit; never overwritten in place. */
  history: Array<{
    status: ClaimReviewStatus;
    atVersion: number;
    reason?: string;
    reviewerId?: string;
  }>;
  reviewRounds: number;
  revisionOf?: string;
  reviewFeedback?: string;
};

export type EvidenceRegistryEntry = {
  id: string;
  edgeId?: string;
  filePath?: string;
  startLine?: number;
  endLine?: number;
  source?: string;
};

export type ObservedFactsSeed = {
  nodeId: string;
  nodeName: string;
  relations: Array<{
    edgeId: string;
    sourceId: string;
    targetId: string;
    type: string;
    evidenceIds: string[];
  }>;
  evidenceIds: string[];
};

/** Immutable analysis seed — set once at context creation, never merged. */
export type AnalysisSeed = {
  operation: 'explain' | 'impact';
  symbol: string;
  rationale: string | null;
  promptPayload: Record<string, unknown>;
  authorizedRelations: Array<{
    edgeId: string;
    sourceId: string;
    targetId: string;
    type: string;
    evidenceIds: string[];
  }>;
  authorizedIds: {
    nodeIds: string[];
    edgeIds: string[];
    evidenceIds: string[];
  };
  nameById: Record<string, string>;
  untrustedSource: {
    filePath: string;
    startLine?: number;
    endLine?: number;
    status: 'verified' | 'partial';
    content: string;
    truncated?: boolean;
  } | null;
  /** Deterministic AST facts (params/branches/returns); not graph-authorizing. */
  semanticFacts?: SemanticFacts | null;
};

export type SpecialistExecutionRecord = {
  specialistId: string;
  taskId: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
  error?: string;
  modelCalls: number;
  estimatedTokens: number;
  latencyMs: number;
};

export type ExecutionBudget = {
  maxModelCalls: number;
  maxEstimatedTokens: number;
  maxReviewRounds: number;
  modelCallsUsed: number;
  estimatedTokensUsed: number;
};

export type ExecutionState = {
  specialists: SpecialistExecutionRecord[];
  completedTaskKeys: string[];
  budget: ExecutionBudget;
  finishReason?:
    | 'complete'
    | 'no_runnable_tasks'
    | 'budget_exhausted'
    | 'timeout'
    | 'review_rounds_exhausted'
    | 'query_no_specialists'
    | 'pending_review';
};

export type SharedReasoningContextData = {
  executionId: string;
  snapshotId: string;
  contextVersion: number;
  /**
   * Highest contextVersion whose Proposed/Revised/UnderReview findings were
   * reviewed. -1 means no review has occurred yet. New findings after this
   * version require another review pass.
   */
  reviewedContextVersion: number;
  observedFacts: ObservedFactsSeed;
  analysisSeed: AnalysisSeed | null;
  evidenceRegistry: Map<string, EvidenceRegistryEntry>;
  claims: LedgerEntry[];
  hypotheses: LedgerEntry[];
  openQuestions: OpenQuestion[];
  contributions: AgentContribution[];
  executionState: ExecutionState;
};

/** Immutable view handed to specialists. */
export type ReadonlySharedReasoningContext = Readonly<{
  executionId: string;
  snapshotId: string;
  contextVersion: number;
  reviewedContextVersion: number;
  observedFacts: Readonly<ObservedFactsSeed>;
  analysisSeed: Readonly<AnalysisSeed> | null;
  evidenceRegistry: ReadonlyMap<string, EvidenceRegistryEntry>;
  claims: readonly LedgerEntry[];
  hypotheses: readonly LedgerEntry[];
  openQuestions: readonly OpenQuestion[];
  contributions: readonly AgentContribution[];
  executionState: Readonly<ExecutionState>;
}>;

export function relationFindingToClaim(finding: RelationFinding): RelationClaim {
  return {
    subjectId: finding.subjectId,
    predicate: finding.predicate,
    objectId: finding.objectId,
    evidenceRefs: finding.evidenceRefs,
  };
}

export function estimateTokensFromText(text: string): number {
  return Math.ceil(text.length / 4);
}
