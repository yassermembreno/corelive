import type {
  AnalysisSeed,
  EvidenceRegistryEntry,
  ExecutionBudget,
  ObservedFactsSeed,
  ReadonlySharedReasoningContext,
  SharedReasoningContextData,
} from './types.js';

export type CreateReasoningContextInput = {
  executionId: string;
  snapshotId: string;
  observedFacts: ObservedFactsSeed;
  analysisSeed?: AnalysisSeed | null;
  evidenceRegistry?: Iterable<EvidenceRegistryEntry>;
  budget?: Partial<ExecutionBudget>;
};

function defaultBudget(partial?: Partial<ExecutionBudget>): ExecutionBudget {
  return {
    maxModelCalls: partial?.maxModelCalls ?? 6,
    maxEstimatedTokens: partial?.maxEstimatedTokens ?? 24_000,
    maxReviewRounds: partial?.maxReviewRounds ?? 2,
    modelCallsUsed: partial?.modelCallsUsed ?? 0,
    estimatedTokensUsed: partial?.estimatedTokensUsed ?? 0,
  };
}

function freezeObserved(facts: ObservedFactsSeed): ObservedFactsSeed {
  return {
    nodeId: facts.nodeId,
    nodeName: facts.nodeName,
    relations: facts.relations.map((r) => ({
      edgeId: r.edgeId,
      sourceId: r.sourceId,
      targetId: r.targetId,
      type: r.type,
      evidenceIds: [...r.evidenceIds],
    })),
    evidenceIds: [...facts.evidenceIds],
  };
}

/**
 * Mutable shared reasoning context for one analysis execution.
 * Specialists never hold this object — only Readonly views.
 */
export class SharedReasoningContext {
  private readonly data: SharedReasoningContextData;
  private readonly versionSnapshots = new Map<
    number,
    ReadonlySharedReasoningContext
  >();

  private constructor(data: SharedReasoningContextData) {
    this.data = data;
    this.versionSnapshots.set(data.contextVersion, this.freezeView());
  }

  static create(input: CreateReasoningContextInput): SharedReasoningContext {
    const registry = new Map<string, EvidenceRegistryEntry>();
    if (input.evidenceRegistry) {
      for (const entry of input.evidenceRegistry) {
        registry.set(entry.id, { ...entry });
      }
    }
    for (const id of input.observedFacts.evidenceIds) {
      if (!registry.has(id)) {
        registry.set(id, { id });
      }
    }
    for (const rel of input.observedFacts.relations) {
      for (const eid of rel.evidenceIds) {
        if (!registry.has(eid)) {
          registry.set(eid, { id: eid, edgeId: rel.edgeId });
        }
      }
      if (!registry.has(rel.edgeId)) {
        registry.set(rel.edgeId, { id: rel.edgeId, edgeId: rel.edgeId });
      }
    }

    return new SharedReasoningContext({
      executionId: input.executionId,
      snapshotId: input.snapshotId,
      contextVersion: 0,
      observedFacts: freezeObserved(input.observedFacts),
      analysisSeed: input.analysisSeed
        ? structuredClone(input.analysisSeed)
        : null,
      evidenceRegistry: registry,
      claims: [],
      hypotheses: [],
      openQuestions: [],
      contributions: [],
      executionState: {
        specialists: [],
        completedTaskKeys: [],
        budget: defaultBudget(input.budget),
      },
    });
  }

  get executionId(): string {
    return this.data.executionId;
  }

  get snapshotId(): string {
    return this.data.snapshotId;
  }

  get contextVersion(): number {
    return this.data.contextVersion;
  }

  /** Internal mutable access for ContributionMerger / ledger only. */
  getMutable(): SharedReasoningContextData {
    return this.data;
  }

  bumpVersion(): number {
    this.data.contextVersion += 1;
    const view = this.freezeView();
    this.versionSnapshots.set(this.data.contextVersion, view);
    return this.data.contextVersion;
  }

  /**
   * Current view — always reflects the latest mutable executionState/budget
   * for the active contextVersion.
   */
  view(): ReadonlySharedReasoningContext {
    const frozen = this.freezeView();
    this.versionSnapshots.set(this.data.contextVersion, frozen);
    return frozen;
  }

  viewAt(version: number): ReadonlySharedReasoningContext | null {
    if (version === this.data.contextVersion) {
      return this.view();
    }
    return this.versionSnapshots.get(version) ?? null;
  }

  private freezeView(): ReadonlySharedReasoningContext {
    const d = this.data;
    return Object.freeze({
      executionId: d.executionId,
      snapshotId: d.snapshotId,
      contextVersion: d.contextVersion,
      observedFacts: freezeObserved(d.observedFacts),
      analysisSeed: d.analysisSeed
        ? (structuredClone(d.analysisSeed) as AnalysisSeed)
        : null,
      evidenceRegistry: new Map(d.evidenceRegistry),
      claims: d.claims.map((c) => ({
        ...c,
        history: c.history.map((h) => ({ ...h })),
        finding: { ...c.finding },
      })),
      hypotheses: d.hypotheses.map((h) => ({
        ...h,
        history: h.history.map((x) => ({ ...x })),
        finding: { ...h.finding },
      })),
      openQuestions: d.openQuestions.map((q) => ({ ...q })),
      contributions: [...d.contributions],
      executionState: {
        specialists: d.executionState.specialists.map((s) => ({ ...s })),
        completedTaskKeys: [...d.executionState.completedTaskKeys],
        budget: { ...d.executionState.budget },
        finishReason: d.executionState.finishReason,
      },
    });
  }
}

export function createReasoningContext(
  input: CreateReasoningContextInput,
): SharedReasoningContext {
  return SharedReasoningContext.create(input);
}
