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

function deepFreeze<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;

  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
    return Object.freeze(value) as T;
  }

  for (const key of Object.keys(value as object)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return Object.freeze(value);
}

function readonlyMap<K, V>(source: Map<K, V>): ReadonlyMap<K, V> {
  const snapshot = new Map(source);
  return new Proxy(snapshot, {
    get(target, prop, receiver) {
      if (prop === 'set' || prop === 'delete' || prop === 'clear') {
        return () => {
          throw new TypeError('evidenceRegistry view is read-only');
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as ReadonlyMap<K, V>;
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
      reviewedContextVersion: -1,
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

  get reviewedContextVersion(): number {
    return this.data.reviewedContextVersion;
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

  markReviewed(atVersion: number): void {
    this.data.reviewedContextVersion = atVersion;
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
    const cloned = {
      executionId: d.executionId,
      snapshotId: d.snapshotId,
      contextVersion: d.contextVersion,
      reviewedContextVersion: d.reviewedContextVersion,
      observedFacts: freezeObserved(d.observedFacts),
      analysisSeed: d.analysisSeed
        ? (structuredClone(d.analysisSeed) as AnalysisSeed)
        : null,
      evidenceRegistry: readonlyMap(d.evidenceRegistry),
      claims: d.claims.map((c) => ({
        ...c,
        history: c.history.map((h) => ({ ...h })),
        finding: {
          ...c.finding,
          evidenceRefs: [...c.finding.evidenceRefs],
          provenance: c.finding.provenance?.map((p) => ({ ...p })),
        },
      })),
      hypotheses: d.hypotheses.map((h) => ({
        ...h,
        history: h.history.map((x) => ({ ...x })),
        finding: {
          ...h.finding,
          evidenceRefs: [...h.finding.evidenceRefs],
          provenance: h.finding.provenance?.map((p) => ({ ...p })),
        },
      })),
      openQuestions: d.openQuestions.map((q) => ({
        ...q,
        relatedFindingIds: [...q.relatedFindingIds],
      })),
      contributions: d.contributions.map((c) => ({
        ...c,
        findings: c.findings.map((f) => ({
          ...f,
          evidenceRefs: [...f.evidenceRefs],
          provenance: f.provenance?.map((p) => ({ ...p })),
        })),
        evidenceRefs: c.evidenceRefs.map((r) => ({ ...r })),
        openQuestions: c.openQuestions.map((q) => ({
          ...q,
          relatedFindingIds: [...q.relatedFindingIds],
        })),
        limitations: c.limitations.map((l) => ({ ...l })),
        execution: { ...c.execution },
      })),
      executionState: {
        specialists: d.executionState.specialists.map((s) => ({ ...s })),
        completedTaskKeys: [...d.executionState.completedTaskKeys],
        budget: { ...d.executionState.budget },
        finishReason: d.executionState.finishReason,
      },
    };

    return deepFreeze(cloned) as ReadonlySharedReasoningContext;
  }
}

export function createReasoningContext(
  input: CreateReasoningContextInput,
): SharedReasoningContext {
  return SharedReasoningContext.create(input);
}
